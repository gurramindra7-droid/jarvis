# Deploying RAG 2.O (one server, free)

Everything runs on one Linux VM with Docker: Caddy (HTTPS + React app) → Express API → MongoDB + ChromaDB.
One origin means the HTTP-only session cookie and CSRF header work exactly as in development.

```
Internet ──443──► Caddy (web) ──/api/*──► api:5000 ──► mongo:27017
                    │                         └──────► chroma:8000
                    └── serves the built React app
```

## 1. Create the server (Oracle Cloud Always Free)
1. Sign up at cloud.oracle.com (card needed for verification only).
2. Compute → Instances → Create: image **Ubuntu 24.04**, shape **VM.Standard.A1.Flex**, **2 OCPU / 12 GB** (the Always Free limit — don't go above it). Add your SSH key.
3. Networking → your VCN → Security List → add Ingress rules for TCP **80** and **443** from `0.0.0.0/0`.
4. Note the public IP.

(Any Ubuntu VM with 4 GB+ RAM works the same way, e.g. Azure for Students credit.)

## 2. Get a domain (needed for HTTPS)
Free: create a subdomain at duckdns.org (e.g. `rag2o.duckdns.org`) and point it at the public IP.

## 3. Install Docker on the server
```bash
ssh ubuntu@<PUBLIC_IP>
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && exit      # log in again afterwards
```

## 4. Deploy
```bash
git clone https://github.com/gurramindra7-droid/RAG.git rag && cd rag/deploy
cp .env.example .env
openssl rand -base64 48                     # paste into JWT_SECRET
nano .env                                   # set DOMAIN, JWT_SECRET, GROQ_API_KEY
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f api   # wait for "[api] RAG 2.O API on ..."
```
Open `https://<DOMAIN>`. Caddy gets the certificate automatically on the first visit.

## 5. Update after pushing new code
```bash
cd ~/rag && git pull && cd deploy && docker compose -f docker-compose.prod.yml up -d --build
```

## 6. Back up
```bash
docker compose -f docker-compose.prod.yml exec mongo mongodump --archive > backup-$(date +%F).archive
```
Also back up the `rag-prod_uploads` and `rag-prod_chroma_data` volumes (`docker run --rm -v rag-prod_uploads:/v -v $PWD:/b alpine tar czf /b/uploads.tgz -C /v .`).

## Troubleshooting
- **Site doesn't load:** check the Security List rules (step 1.3). If still blocked, Oracle's Ubuntu image firewall may be the cause:
  `sudo iptables -I INPUT 6 -p tcp -m multiport --dports 80,443 -j ACCEPT && sudo netfilter-persistent save`
- **Certificate errors:** DOMAIN must resolve to this server's IP before the first start (`ping <DOMAIN>`).
- **Signed out immediately:** you're on `http://`; production cookies are Secure, use `https://`.
- **Answers fail:** check `GROQ_API_KEY` and the free-tier rate limits in the Groq console.

## Public demo for recruiters
Create a demo company with sample (fake) documents, then invite two **Read-only** accounts, e.g. `intern@demo` (no access to the HR folder) and `hr@demo` (HR department). Read-only users can't upload or change anything, so it's safe to put their logins in the README and the LinkedIn post.
