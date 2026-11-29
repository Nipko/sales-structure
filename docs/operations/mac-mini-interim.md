# Ambiente provisional en el Mac mini

**Estado:** vigente mientras no exista el ambiente de AWS (ver `docs/research/2026-11-23/`). Se retira cuando AWS reciba tráfico.
**Fuente de verdad en código:** `infra/docker/docker-compose.mac.yml`, `infra/scripts/mac/`.

El VPS se retiró el 2026-11-24 sin migrar datos. Mientras se monta AWS, la plataforma completa corre en un Mac mini (Apple Silicon) detrás de Cloudflare Tunnel, para pruebas y para que los dominios públicos respondan. **No es producción:** internet y energía de una casa, sin réplica y sin copia fuera del equipo. No conectes clientes reales sin activar antes el respaldo diario (`infra/backup/`, destino R2).

## Qué corre

`docker-compose.mac.yml` tiene los mismos servicios que `docker-compose.prod.yml` sin la pila de observabilidad (dozzle, uptime-kuma, grafana, loki, promtail). Los errores siguen yendo a Sentry si `SENTRY_DSN` está puesto.

| Servicio | Hostname público |
|---|---|
| landing | `parallly-chat.cloud`, `www.parallly-chat.cloud` |
| dashboard | `admin.parallly-chat.cloud` |
| api | `api.parallly-chat.cloud` |
| whatsapp | `wa.parallly-chat.cloud` |
| worker, postgres, pgbouncer, redis, tunnel | sin hostname |

Diferencias con el compose de producción, todas a propósito:

- Las imágenes **se construyen en el Mac** (`parallext-*:local`). Las de ghcr.io son amd64 y correrían emuladas en arm64.
- Los Dockerfiles de API y worker se construyen con `BUILD_NODE_OPTIONS=--max-old-space-size=6144`: en la VM de Colima (10 GB) V8 se queda en ~2 GB de heap y `nest build` muere con 137. En CI el argumento va vacío.
- PgBouncer usa `AUTH_TYPE=scram-sha-256`: un PostgreSQL 16 nuevo guarda las contraseñas en scram y con md5 falla con `wrong password type`.
- Los volúmenes se llaman `parallly-mac-*`, el proyecto de compose es `parallly` y ningún servicio publica puertos en el host.

## Instalación

Requisitos en el Mac: Docker (Colima o Docker Desktop), `git`, `cloudflared` (Homebrew), suspensión desactivada y `autorestart` activo (`pmset -g`).

```bash
git clone https://github.com/Nipko/sales-structure.git ~/parallly && cd ~/parallly
infra/scripts/mac/generate-env.sh       # genera los secretos internos; nunca sobrescribe un .env
# editar .env: al menos una clave de LLM (OpenAI también da los embeddings)
for s in api worker whatsapp dashboard landing; do infra/scripts/mac/dc.sh build $s; done   # de a una: en paralelo se queda sin memoria
infra/scripts/mac/dc.sh up -d postgres redis pgbouncer
infra/scripts/mac/dc.sh run --rm api npx prisma migrate deploy --schema=prisma/schema.prisma
infra/scripts/mac/dc.sh run --rm api npm run migrate:tenants
infra/scripts/mac/dc.sh run --rm api node prisma/seed-billing-plans.js
infra/scripts/mac/dc.sh up -d
```

El `.env` vive solo en el Mac. Respalda `ENCRYPTION_KEY` fuera del equipo: sin ella no se descifran los tokens de canal ni las credenciales de los tenants.

Usuario super_admin (lo crea el dueño, con su propia contraseña):

```bash
infra/scripts/mac/create-admin.sh <correo>   # pide la contraseña sin mostrarla
```

`prisma/seed-admin.ts` no corre dentro de la imagen (ts-node falla con `ERR_UNKNOWN_FILE_EXTENSION`); el script hace lo mismo en JavaScript.

## Secretos

`generate-env.sh` genera los internos; `fill-internal-secrets.sh` agrega a un `.env` existente los que le falten (claves de tenant, secreto del correo entrante, VAPID) sin tocar los que ya tienen valor. Los externos los llena el dueño a mano:

| Prioridad | Variables | Para qué | Dónde se obtiene |
|---|---|---|---|
| Obligatoria | `OPENAI_API_KEY` (o al menos otra de LLM) | El agente responde; OpenAI también da los embeddings | platform.openai.com → API keys. Otras: console.anthropic.com, aistudio.google.com, platform.deepseek.com, console.x.ai |
| Alta | `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (`SMTP_PORT=587`) | Verificación de correo, recuperar contraseña, avisos | Proveedor transaccional (Resend, Brevo, SES) o Google Workspace con contraseña de aplicación |
| Alta para canales | `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`, `META_BUSINESS_ID`, `SYSTEM_USER_ID`, `META_SOLUTION_ID` | WhatsApp Embedded Signup y webhooks | developers.facebook.com → la app (Configuración básica); `CONFIG_ID` en Facebook Login for Business → Configuraciones; usuario del sistema en business.facebook.com → Usuarios del sistema |
| Media | `MESSENGER_FB_LOGIN_CONFIG_ID`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | Conectar Messenger e Instagram | Misma app de Meta: configuración de login de Messenger y producto Instagram API |
| Media | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | Entrar con Google y Google Calendar | console.cloud.google.com → Credenciales → ID de cliente OAuth (web) con las URI de redirección del `.env` |
| Baja | `MS_AUTH_CLIENT_ID/SECRET`, `MS_CLIENT_ID/SECRET` | Entrar con Microsoft y Outlook Calendar | portal.azure.com → Registros de aplicaciones |
| Baja | `SENTRY_DSN` | Errores | sentry.io → proyecto → Client Keys |
| Baja | `TELEGRAM_ALERT_BOT_TOKEN`, `TELEGRAM_ALERT_CHAT_ID` | Alertas del Ops Center | @BotFather en Telegram; el chat id con `getUpdates` del bot |
| Baja | `OWNER_COUPON_PIN` | Cupones de alto impacto (4+ caracteres) | Lo elige el dueño |
| Vacía a propósito | `WOMPI_*`, `STRIPE_*` | Cobro de suscripciones | No se cobra desde este ambiente |

No se usan aquí: `FACTUS_*` (facturación electrónica), `OFFSITE_*` (respaldo; se configura con `infra/backup/`), `HUBSPOT_*`, `PIPEDRIVE_*`, y los de despliegue (`SERVER_*`, `CLOUDFLARE_TUNNEL_TOKEN`, `GRAFANA_PASSWORD`). Después de editar el `.env`: `dc.sh up -d api worker whatsapp`.

## Túnel

Es el mismo túnel `parallext` que usaba el VPS. Es **remotely managed**: las rutas (hostname → servicio) se editan en el panel de Cloudflare (Zero Trust → Networks → Tunnels → parallext → Public hostnames) y el panel prevalece sobre el `ingress` local. Como las rutas apuntan a nombres de servicio de compose (`api:3000`, `dashboard:3001`, `whatsapp:3002`, `landing:80`), sirven igual en el Mac sin cambios.

El contenedor `tunnel` monta `~/.cloudflared-parallly/` (separado de `~/.cloudflared/`, que puede ser de otra cuenta de Cloudflare) y solo necesita las credenciales:

```
~/.cloudflared-parallly/
  <tunnel-id>.json    # credenciales del túnel
  config.yml          # tunnel + credentials-file; el ingress es solo respaldo
```

El `cert.pem` de la cuenta (de `cloudflared tunnel login`) da permisos de administración sobre toda la cuenta: guárdalo fuera de la carpeta montada (por ejemplo `HOME=~/.cf-parallly-home cloudflared tunnel login`) y úsalo solo con `--origincert` para generar credenciales.

Rutas del panel que sobran desde que no hay observabilidad: `status.`, `grafana.` y `logs.parallly-chat.cloud` (apuntan a contenedores que no existen). `www.parallly-chat.cloud` es un CNAME a la raíz y tiene su propia ruta a `http://landing:80` (agregada el 2026-11-27; sin ella el túnel respondía 404).

`config.yml` de respaldo:

```yaml
tunnel: <tunnel-id>
credentials-file: /etc/cloudflared/<tunnel-id>.json
ingress:
  - hostname: parallly-chat.cloud
    service: http://landing:80
  - hostname: www.parallly-chat.cloud
    service: http://landing:80
  - hostname: admin.parallly-chat.cloud
    service: http://dashboard:3001
  - hostname: api.parallly-chat.cloud
    service: http://api:3000
  - hostname: wa.parallly-chat.cloud
    service: http://whatsapp:3002
  - service: http_status:404
```

Credenciales del túnel existente: `cloudflared --origincert ~/.cf-parallly-home/.cloudflared/cert.pem tunnel token --cred-file ~/.cloudflared-parallly/<id>.json parallext`.

## Actualizar

```bash
cd ~/parallly && git pull
for s in api worker whatsapp dashboard landing; do infra/scripts/mac/dc.sh build $s; done
infra/scripts/mac/dc.sh run --rm api npx prisma migrate deploy --schema=prisma/schema.prisma
infra/scripts/mac/dc.sh run --rm api npm run migrate:tenants
infra/scripts/mac/dc.sh up -d
```

Las migraciones van antes de recrear contenedores, igual que en `deploy.yml`. El flujo de GitHub Actions no despliega aquí.

## Pendientes conocidos

- Colima no arranca solo después de reiniciar el Mac. Hasta configurarlo (`brew services start colima`), un reinicio deja la plataforma abajo.
- Sin respaldo fuera del equipo hasta configurar `infra/backup/` con R2.
