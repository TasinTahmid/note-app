# ছয়টি ফেজের বিস্তারিত নোট

এই প্রজেক্টের আসল লক্ষ্য নোট অ্যাপ বানানো না। লক্ষ্য হলো শেখা, **ব্যবহারকারী কিছু টের না পেয়ে কীভাবে নতুন ভার্সন deploy করা যায়** (zero-downtime deployment)। তাই অ্যাপটা ছোট, কিন্তু চালু হওয়া, বন্ধ হওয়া আর মাঝপথে থেমে যাওয়া খুব যত্ন করে সামলানো হয়েছে।

| ফেজ | কী বানানো হয়েছে | কেন দরকার |
|---|---|---|
| ১ | API, ডাটাবেস, graceful shutdown | সবকিছুর ভিত্তি |
| ২ | ওয়েব পেজ, nginx | ব্যবহারকারীর দেখার অংশ, আর ALB-র নকল |
| ৩ | CSV export, worker, SQS, S3 | লম্বা কাজ, যা deploy-এর মাঝেও টিকে থাকে |
| ৪ | Sweeper, seed, health-loop | হারানো কাজ উদ্ধার, আর টেস্ট করার টুল |
| ৫ | ECS task definition, GitHub Actions | নিজে থেকে AWS-এ deploy |
| ৬ | README | AWS বানানোর চেকলিস্ট আর টেস্টের পরিকল্পনা |

## পুরো ছবিটা

```
ব্রাউজার ──► nginx (AWS-এ ALB) ─┬─ /api/*   ──► api ──► PostgreSQL
                                 └─ বাকি সব ──► web ──► (নোট আনতে) api

Export:  api ──► SQS ──► worker ──► S3 ──► ব্রাউজার সরাসরি ডাউনলোড করে
```

---

## ফেজ ১: API আর ডাটাবেস

### কী আর কোথায়

| ফাইল | কাজ |
|---|---|
| [api/src/server.js](../api/src/server.js) | API চালু করে, সব route জোড়া দেয় |
| [api/src/routes/notes.js](../api/src/routes/notes.js) | নোট দেখা, যোগ করা, মোছা |
| [api/src/routes/health.js](../api/src/routes/health.js) | `/api/health`: API বেঁচে আছে কিনা |
| [api/src/lib/config.js](../api/src/lib/config.js) | environment variable পড়ে আর যাচাই করে |
| [api/src/lib/logger.js](../api/src/lib/logger.js) | JSON লগ লেখে |
| [api/src/lib/db.js](../api/src/lib/db.js) | ডাটাবেস সংযোগ |
| [api/src/lib/shutdown.js](../api/src/lib/shutdown.js) | ঠিকমতো বন্ধ হওয়া |
| [api/prisma/](../api/prisma/) | টেবিলের নকশা আর migration |
| [api/Dockerfile](../api/Dockerfile) | API-র image |
| [docker-compose.yml](../docker-compose.yml) | লোকালি সব একসাথে চালায় |

### কেন এভাবে

- **Graceful shutdown:** deploy-এর সময় ECS পুরোনো কনটেইনারকে `SIGTERM` পাঠায়। তখন API নতুন সংযোগ নেওয়া বন্ধ করে, চলতি request শেষ করে, তারপর বন্ধ হয়। এটা না থাকলে মাঝপথের request-গুলো এরর পেত।
- **Keep-alive ৬৫ সেকেন্ড:** ALB খালি সংযোগ ৬০ সেকেন্ড খোলা রাখে। অ্যাপ আগে বন্ধ করে দিলে ALB মাঝে মাঝে 502 দেয়। তাই অ্যাপ সবসময় ALB-র চেয়ে বেশিক্ষণ খোলা রাখে।
- **Health check ডাটাবেস দেখে না:** দেখলে, ডাটাবেসের ছোট একটা সমস্যায় ECS সব API একসাথে বদলাতে শুরু করত, আর অবস্থা আরও খারাপ হতো।
- **ভুল সেটিং হলে চালুই হয় না (fail fast):** ফলে ভুল ভার্সন কখনো traffic পায় না, পুরোনোটা চলতে থাকে।
- **Migration আলাদা ধাপ:** কয়েকটা API একসাথে চালু হলেও migration একবারই চলে।

---

## ফেজ ২: ওয়েব পেজ আর nginx

### কী আর কোথায়

| ফাইল | কাজ |
|---|---|
| [web/app/page.tsx](../web/app/page.tsx) | হোম পেজ, নোটের তালিকা |
| [web/app/layout.tsx](../web/app/layout.tsx) | পেজের কাঠামো, ফুটারে দুই ভার্সন |
| [web/app/components/AddNoteForm.tsx](../web/app/components/AddNoteForm.tsx) | নোট যোগ করার ফর্ম |
| [web/app/components/DeleteNoteButton.tsx](../web/app/components/DeleteNoteButton.tsx) | Delete বাটন |
| [web/app/healthz/route.ts](../web/app/healthz/route.ts) | web বেঁচে আছে কিনা |
| [web/app/lib/api.ts](../web/app/lib/api.ts) | সার্ভার থেকে API-কে ডাকে |
| [web/app/lib/chunkReload.ts](../web/app/lib/chunkReload.ts) | পুরোনো পেজ রিলোড করে |
| [proxy/nginx.conf](../proxy/nginx.conf) | লোকালি ALB-র কাজ করে |

### কেন এভাবে

- **SSR:** নোটসহ পুরো HTML সার্ভারে তৈরি হয়ে আসে।
- **API-কে ডাকার দুই রাস্তা:** web সার্ভার ডাকে `http://api:4000`, ব্রাউজার ডাকে `/api/...`। ব্রাউজারকে API-র আসল ঠিকানা জানতে হয় না, তাই একই image লোকালি আর AWS-এ চলে।
- **ফুটারে ভার্সন:** deploy চলাকালে চোখের সামনে দেখা যায় কোন ভার্সন উত্তর দিচ্ছে।
- **পুরোনো পেজ রিলোড (version skew):** deploy-এর আগে খোলা পেজ এমন JS ফাইল চাইতে পারে, যা নতুন কনটেইনারে নেই। তখন পেজ একবার রিলোড হয়। বারবার যেন না হয়, সেই ব্যবস্থাও আছে।
- **API বন্ধ থাকলেও পেজ খোলে:** 500 এররের বদলে একটা বার্তা দেখায়।

---

## ফেজ ৩: CSV export

এটাই প্রজেক্টের সবচেয়ে গুরুত্বপূর্ণ অংশ। Export-এ কয়েক মিনিট লাগে, আর সেই সময় deploy হলেও কাজ হারানো চলবে না।

### কী আর কোথায়

| ফাইল | কাজ |
|---|---|
| [api/src/routes/exports.js](../api/src/routes/exports.js) | export শুরু, অবস্থা দেখা, ডাউনলোড লিংক |
| [api/src/worker.js](../api/src/worker.js) | SQS থেকে কাজ নেয়, heartbeat, retry, shutdown |
| [api/src/jobs/exportCsv.js](../api/src/jobs/exportCsv.js) | ডাটাবেস থেকে পড়ে CSV বানিয়ে S3-তে পাঠায় |
| [api/src/lib/sqs.js](../api/src/lib/sqs.js), [s3.js](../api/src/lib/s3.js) | SQS আর S3-এর সাথে কথা বলে |
| [web/app/components/ExportPanel.tsx](../web/app/components/ExportPanel.tsx) | Export-এর UI |
| [scripts/localstack-init.sh](../scripts/localstack-init.sh) | লোকালি queue আর bucket বানায় |

### ধাপে ধাপে কী হয়

1. ব্রাউজার `POST /api/exports` পাঠায়। API ডাটাবেসে job লেখে (`pending`), SQS-এ message দেয়, আর সঙ্গে সঙ্গে উত্তর দেয়।
2. Worker message নেয়, job-কে `processing` করে, নোট পড়ে S3-তে CSV লেখে।
3. প্রতি ৬০ সেকেন্ডে heartbeat পাঠিয়ে জানায়, "আমি এখনো কাজ করছি"।
4. শেষে job হয় `done`, তারপর message মোছা হয়।
5. ব্রাউজার প্রতি ৫ সেকেন্ডে অবস্থা দেখে, `done` হলে S3 থেকে সরাসরি ডাউনলোড করে।

### Worker-এর মাঝপথে deploy হলে

```
SIGTERM → upload বাতিল → ডাটাবেসে job আবার pending → message queue-তে ফেরত → বন্ধ
                                                              ↓
                                             নতুন worker সঙ্গে সঙ্গে শুরু করে
```

### কেন এভাবে

- **কাজটা আলাদা worker-এ:** কোনো HTTP request আটকে থাকে না, তাই web আর api যেকোনো সময় বদলানো যায়।
- **একই job, একই ফাইল (idempotent):** আবার চালালে আগের ফাইলের ওপর লেখে, দ্বিতীয় ফাইল হয় না।
- **Job দখল (claim) করা:** SQS একই message দুবার দিতে পারে। ডাটাবেসে আগে যে দখল করে, শুধু সে-ই কাজ করে।
- **আগে ডাটাবেস, পরে message ফেরত:** উল্টো হলে নতুন worker-এর লেখা অবস্থা পুরোনোটা মুছে দিতে পারত।
- **`Idempotency-Key`:** একই request দুবার এলেও job একটাই হয়।
- **৩ বার ব্যর্থ হলে `failed`:** deploy-এর কারণে থামলে সেটা ব্যর্থতা হিসেবে ধরা হয় না।

### টেস্টে ধরা পড়া একটা সমস্যা

শুরুতে worker বন্ধের সময় চলতি SQS poll মাঝপথে কেটে দিত। তখন message সেই কাটা সংযোগে গিয়ে ৫ মিনিট আটকে থাকত। এখন worker শেষ poll-টা শেষ হতে দেয় (সর্বোচ্চ ২০ সেকেন্ড)।

---

## ফেজ ৪: Sweeper আর টেস্টের টুল

### কী আর কোথায়

| ফাইল | কাজ |
|---|---|
| [api/src/jobs/sweeper.js](../api/src/jobs/sweeper.js) | প্রতি ২ মিনিটে আটকে থাকা job খুঁজে আবার queue-তে দেয় |
| [api/scripts/seed.js](../api/scripts/seed.js) | টেস্টের নোট যোগ করে |
| [scripts/health-loop.sh](../scripts/health-loop.sh) | প্রতি ০.২ সেকেন্ডে request পাঠিয়ে ব্যর্থতা গোনে |

### কেন এভাবে

- **Sweeper কেন লাগে:** export শুরু মানে দুটো কাজ, ডাটাবেসে লেখা আর SQS-এ পাঠানো। মাঝখানে API মারা গেলে job চিরকাল `pending` থাকত। Sweeper সেটা খুঁজে আবার পাঠায়। ডাটাবেসকেই আসল সত্য ধরার এই কৌশলকে বলে **outbox pattern**।
- **Advisory lock:** কয়েকটা worker থাকলেও একবারে একজনই sweep করে।
- **Health loop:** deploy-এর সময় আসলেই কোনো request ব্যর্থ হলো কিনা, তার প্রমাণ দেয়।

---

## ফেজ ৫: AWS-এ deploy করার ফাইল

### কী আর কোথায়

| ফাইল | কাজ |
|---|---|
| [ecs/web-taskdef.json](../ecs/web-taskdef.json), [api](../ecs/api-taskdef.json), [worker](../ecs/worker-taskdef.json) | ECS-কে বলে কোন image, কত CPU/মেমরি, কী সেটিং |
| [ecs/render.sh](../ecs/render.sh) | `<REGION>`-এর মতো খালি জায়গা পূরণ করে |
| [ecs/migrate.sh](../ecs/migrate.sh) | AWS-এ migration চালায়, ব্যর্থ হলে deploy থামায় |
| [.github/workflows/web.yml](../.github/workflows/web.yml) | web deploy |
| [.github/workflows/api.yml](../.github/workflows/api.yml) | migration, তারপর api আর worker deploy |

### Push করলে যা হবে

```
main-এ push → image build → Docker Hub → migration (শুধু api) → ECS deploy → সুস্থ হওয়া পর্যন্ত অপেক্ষা
```

### কেন এভাবে

- **OIDC:** GitHub অল্প সময়ের জন্য AWS-এ ঢোকার অনুমতি পায়। কোথাও AWS-এর গোপন key জমা রাখতে হয় না।
- **Migration নতুন image দিয়ে, deploy-এর আগে:** নতুন কোড চালু হওয়ার আগেই টেবিল তৈরি থাকে। তখন পুরোনো কোডও চলছে, তাই migration-এ শুধু নতুন জিনিস যোগ করা যাবে।
- **api আর worker একসাথে:** দুটো একই image, তাই একই ভার্সনে থাকা দরকার।
- **`ECS_CLUSTER` না থাকলে deploy বাদ:** AWS বানানোর আগে `main`-এ push করলেও workflow ব্যর্থ হবে না।

---

## ফেজ ৬: README

[README.md](../README.md)-তে আছে:

- লোকালি চালানোর নিয়ম
- AWS-এ কী কী বানাতে হবে, তার ক্রমানুসারে চেকলিস্ট
- প্রতিটা IAM role-এর policy, সরাসরি কপি করার মতো
- ECS-এর কোন সেটিং কেন লাগে
- zero-downtime-এর ৭টা টেস্ট
- কোন সমস্যায় অ্যাপ কী করে

**কেন:** AWS-এর অংশটা তুমি নিজে হাতে বানাবে, তাই প্রতিটা ধাপ আর তার কারণ লেখা দরকার ছিল।

---

## স্পেক থেকে যা বদলেছে

| বদল | কারণ |
|---|---|
| Node 20 → 24 | Node 20-এর সাপোর্ট এপ্রিল ২০২৬-এ শেষ |
| `maxReceiveCount` ৫ → ২০ | প্রতিটা deploy-ও একবার গোনা হয়, তাই ভালো message বাতিল হয়ে যেতে পারত |
| web-এ `KEEP_ALIVE_TIMEOUT=65000` | নাহলে মাঝে মাঝে 502 আসতে পারত |
| Migration-এর আগে নতুন task definition | নাহলে পুরোনো image দিয়ে migration চলত |
| Export প্রায় ২ মিনিটের | তুমি ২০-৩০ মিনিটের export চাওনি |

পুরো তালিকা আছে [PROGRESS.md](../PROGRESS.md)-তে।

## কী টেস্ট হয়েছে, কী হয়নি

**হয়েছে (লোকালি):**

- নোট যোগ, দেখা আর মোছা
- ১২০০ নোটের পুরো export আসল ব্রাউজারে: ২ মিনিট ৫ সেকেন্ড
- export-এর মাঝে worker বন্ধ করা: নতুন worker সঙ্গে সঙ্গে কাজ ধরেছে, ফাইল একটাই
- worker হঠাৎ মেরে ফেলা: ২৯৯ সেকেন্ড পরে আরেকজন কাজ ধরেছে
- SQS আর S3 বন্ধ থাকা, একই message দুবার আসা, হারানো job

**হয়নি:** আসল AWS আর GitHub Actions-এ কিছুই চালানো হয়নি, কারণ ওগুলো এখনো বানানো হয়নি। Workflow আর task definition শুধু লোকালি যাচাই করা হয়েছে। **আসল zero-downtime-এর প্রমাণ পাবে README-র টেস্টগুলো AWS-এ চালালে।**

## এরপর তোমার কাজ

1. লোকালি অ্যাপটা চালিয়ে export-এর মাঝে `docker compose restart worker` দিয়ে দেখো।
2. README-র ৫ নম্বর অংশ ধরে AWS-এর জিনিসগুলো বানাও। চালু থাকলেই খরচ হয়, তাই কাজ শেষে মুছে দিও।
3. GitHub-এ secrets আর variables দাও, `ECS_CLUSTER` সবার শেষে।
4. কোড `main`-এ merge করো, তারপর README-র ৯ নম্বর অংশের টেস্টগুলো চালাও।
