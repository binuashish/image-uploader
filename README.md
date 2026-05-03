# 🖼️ Image Uploader — S3 + NGINX Load Balancer + GitHub Actions CI

A production-style backend system that accepts image uploads via a REST API, stores them in **AWS S3**, and distributes traffic across multiple Node.js instances using **NGINX** as a round-robin load balancer. Fully containerised with Docker and continuously integrated with **GitHub Actions**.

---

## 📁 Project Structure

```
image-uploader/
├── src/
│   └── server.js              # Express API (POST /upload, GET /health)
├── nginx/
│   ├── nginx.conf             # Config for bare-metal / VM deployment
│   └── nginx.docker.conf      # Config for Docker Compose deployment
├── tests/
│   └── server.test.js         # Jest unit tests (AWS SDK mocked)
├── .github/
│   └── workflows/
│       └── ci.yml             # GitHub Actions pipeline
├── Dockerfile                 # Multi-stage production image
├── docker-compose.yml         # Full stack: 2 instances + NGINX
├── package.json
├── .env.example
└── README.md
```

---

## ⚡ Quick Start

### Prerequisites
- Node.js ≥ 18
- An AWS account with an S3 bucket
- (Optional) Docker + Docker Compose for containerised run
- (Optional) NGINX installed locally for bare-metal load balancing

---

## 🔑 Environment Variables

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

| Variable | Description |
|---|---|
| `AWS_REGION` | AWS region of your S3 bucket (e.g. `us-east-1`) |
| `AWS_ACCESS_KEY_ID` | IAM user access key |
| `AWS_SECRET_ACCESS_KEY` | IAM user secret key |
| `S3_BUCKET_NAME` | Name of your S3 bucket |
| `USE_SIGNED_URLS` | `true` → return pre-signed URLs (expire in 1 h); `false` → public URL |
| `PORT` | Server port (default `3001`) |
| `INSTANCE_ID` | Human-readable label shown in logs and responses |

### Minimum required S3 bucket policy (if `USE_SIGNED_URLS=false`)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::YOUR-BUCKET-NAME/*"
    }
  ]
}
```

For signed URLs the bucket can stay **private** — no public policy needed.

---

## 🚀 Setup Steps

### Option A — Bare-metal (Node.js + system NGINX)

```bash
# 1. Install dependencies
npm install

# 2. Export environment variables (or use a .env loader)
export AWS_REGION=us-east-1
export AWS_ACCESS_KEY_ID=...
export AWS_SECRET_ACCESS_KEY=...
export S3_BUCKET_NAME=my-bucket
export USE_SIGNED_URLS=false

# 3. Start two backend instances (each in a separate terminal)
npm run start:3001   # Instance 1 → localhost:3001
npm run start:3002   # Instance 2 → localhost:3002

# 4. Configure and reload NGINX (see section below)
```

### Option B — Docker Compose (recommended)

```bash
# 1. Fill in .env
cp .env.example .env && nano .env

# 2. Build and start everything
docker compose up --build

# Services started:
#   uploader-1  → port 3001
#   uploader-2  → port 3002
#   nginx       → port 80  (load balancer)
```

To scale to more instances:
```bash
docker compose up --build --scale uploader-1=1 --scale uploader-2=1
# Add a third instance by duplicating the service block in docker-compose.yml
```

---

## 🔁 Running Multiple Instances

Each instance is identical code but launched with a different `PORT` and `INSTANCE_ID`:

```bash
# Terminal 1
PORT=3001 INSTANCE_ID=instance-1 node src/server.js

# Terminal 2
PORT=3002 INSTANCE_ID=instance-2 node src/server.js
```

The `instance` field is returned in every API response, making it easy to verify which server handled each request.

---

## ⚖️ NGINX Configuration

### nginx/nginx.conf (bare-metal)

```nginx
upstream image_uploader_backend {
    # Round-robin is NGINX's default — no directive needed.
    # Alternatives: "least_conn;"  or  "ip_hash;"
    server localhost:3001;
    server localhost:3002;
}

server {
    listen 80;

    client_max_body_size 4M;   # Must be >= backend's 2 MB + multipart overhead

    location /upload {
        proxy_pass         http://image_uploader_backend;
        proxy_http_version 1.1;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_request_buffering off;         # Stream multipart without buffering
    }

    location /health {
        proxy_pass http://image_uploader_backend;
    }
}
```

### Apply the config

```bash
sudo cp nginx/nginx.conf /etc/nginx/nginx.conf
sudo nginx -t              # Test config syntax
sudo systemctl reload nginx
```

### Verify round-robin

```bash
# Six requests → should alternate between instance-1 and instance-2
for i in $(seq 6); do
  curl -s http://localhost/health | python3 -m json.tool | grep instance
done
```

---

## 🔄 GitHub Actions Explanation

The pipeline at `.github/workflows/ci.yml` runs on every **push** and **pull_request**.

### Jobs

| Job | Trigger | What it does |
|---|---|---|
| **test** | Always | Runs on Node 18 and 20 in parallel. Installs deps with `npm ci`, lints with ESLint, then runs Jest unit tests. AWS SDK is mocked — no real credentials needed. Pipeline **fails** if any test fails. |
| **build-verify** | After `test` passes | Starts the server on port 3001, waits up to 10 s for it to respond, hits `/health`, and asserts the JSON response. Pipeline **fails** if the server doesn't start. |
| **docker-build** | After `build-verify`, push to `main`/`master` only | Builds the Docker image, runs a container, and verifies the health endpoint. |

### Why tests don't need real AWS credentials

`server.test.js` uses `jest.mock()` to replace `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` with stubs that return immediately. The CI workflow sets dummy `FAKE_KEY` values just to satisfy the SDK constructor — no real S3 calls are made.

To add real integration tests (S3 + NGINX), store your credentials in **GitHub → Settings → Secrets and variables → Actions** and reference them as:
```yaml
env:
  AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
```

---

## 📡 API Reference

### `POST /upload`

Upload a single image file.

**Request**
```
Content-Type: multipart/form-data
Field name: image
Constraints: JPG or PNG, max 2 MB
```

**Success response `200`**
```json
{
  "url": "https://my-bucket.s3.amazonaws.com/1719000000000-uuid.jpg",
  "key": "1719000000000-uuid.jpg",
  "size": 48320,
  "instance": "instance-1"
}
```

**Error responses**

| Status | Condition |
|---|---|
| `400` | No file attached |
| `413` | File > 2 MB |
| `415` | Not a JPG or PNG |
| `500` | S3 or server error |

---

### `GET /health`

Returns the health status of the instance that handled the request.

```json
{
  "status": "ok",
  "instance": "instance-2",
  "port": 3002,
  "timestamp": "2024-07-01T12:00:00.000Z"
}
```

---

## 🧪 Testing with curl

```bash
# Upload an image through the load balancer (port 80)
curl -X POST http://localhost/upload \
  -F "image=@/path/to/photo.jpg"

# Upload directly to a specific instance (bypass NGINX)
curl -X POST http://localhost:3001/upload \
  -F "image=@/path/to/photo.jpg"

# Try to upload a text file → expect 415
curl -X POST http://localhost/upload \
  -F "image=@/etc/hosts"

# Run 6 uploads and watch instance rotation
for i in $(seq 6); do
  curl -s -X POST http://localhost/upload \
    -F "image=@/path/to/photo.jpg" | python3 -m json.tool | grep instance
done
```

### Expected round-robin output

```
"instance": "instance-1"
"instance": "instance-2"
"instance": "instance-1"
"instance": "instance-2"
"instance": "instance-1"
"instance": "instance-2"
```

---

## ✅ Running Tests Locally

```bash
npm test                 # Unit tests (no AWS credentials needed)
npm run test:coverage    # With coverage report
```

---

## ⭐ Bonus Features Implemented

| Feature | Details |
|---|---|
| **Image resizing** | `sharp` resizes images to max 1920×1080 before uploading (preserves aspect ratio) |
| **Signed S3 URLs** | Set `USE_SIGNED_URLS=true` → response URL expires after 1 hour |
| **Dockerised** | Multi-stage `Dockerfile` + `docker-compose.yml` for one-command startup |
| **Multi-matrix CI** | Tests run on both Node 18 and Node 20 in parallel |

---

## 🔐 Security Notes

- Never commit `.env` (it's in `.gitignore`)
- Use IAM roles on EC2 instead of static keys in production
- Enable S3 bucket versioning and access logging
- Consider CloudFront in front of S3 for CDN + HTTPS on public URLs

---

## 📝 Sample Request / Response (Postman)

**POST** `http://localhost/upload`  
Body → form-data → key: `image`, type: File, value: *(select a JPG/PNG)*

```json
HTTP/1.1 200 OK
{
    "url": "https://my-uploads-bucket.s3.amazonaws.com/1719432001234-3f7a1b2c-....jpg",
    "key": "1719432001234-3f7a1b2c-....jpg",
    "size": 94210,
    "instance": "instance-1"
}
```