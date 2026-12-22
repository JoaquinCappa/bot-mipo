# Mi Potrero — Sistema Interno (Bot WhatsApp + API Express + Panel Next.js)

Monorepo full-stack para gestionar partidos de fútbol amateur (**Mi Potrero**):
- **`packages/shared`**: Tipos TypeScript, enums y esquemas Zod compartidos.
- **`apps/server`**: API REST en Express + Bot de WhatsApp (`@whiskeysockets/baileys`) + Prisma ORM (PostgreSQL).
- **`apps/web`**: Panel interno privado en React / Next.js (App Router) + Tailwind CSS.

---

## 1. Requisitos e Inicio Rápido

### Paso 1: Levantar PostgreSQL
Tenés dos opciones:
- **Opción A (Docker Desktop abierto)**:
  ```powershell
  npm run db:up
  ```
  Levanta PostgreSQL 16 en `localhost:5433` con un volumen nombrado fuera de OneDrive.
- **Opción B (PostgreSQL local de Windows en puerto 5432)**:
  Actualizá `DATABASE_URL` en `.env` y `apps/server/.env` apuntando a tu instancia local:
  ```env
  DATABASE_URL="postgresql://postgres:TU_CLAVE@localhost:5432/mi_potrero?schema=public"
  ```

### Paso 2: Aplicar esquema y datos iniciales de prueba
```powershell
npm run db:push
npm run db:seed
```

### Paso 3: Iniciar Backend + Bot y Panel Web
Abrí dos terminales en la carpeta `bot/`:

**Terminal 1 — API Express + Bot WhatsApp (`http://localhost:4000`)**:
```powershell
npm run dev:server
```

**Terminal 2 — Panel Admin Web (`http://localhost:3000`)**:
```powershell
npm run dev:web
```

---

## 2. Acceso al Panel y Vinculación de WhatsApp

1. Ingresá a `http://localhost:3000/login`.
2. Clave por defecto (`ADMIN_PASSWORD` en `.env` y `apps/web/.env.local`):
   ```text
   mipotrero-admin-2026
   ```
3. Para vincular WhatsApp: escaneá el QR que aparece en la consola del servidor **o hacé clic en "Ver QR para vincular"** directamente en la barra lateral izquierda del panel web.

> **Nota sobre OneDrive**: La sesión Signal de Baileys y los comprobantes descargados se guardan automáticamente en `%LOCALAPPDATA%\mi-potrero\` para evitar bloqueos de sincronización con OneDrive.

---

## 3. Comandos del Bot de WhatsApp

- `!partido` — Muestra cancha, fecha/hora, formato (`F5`/`F7`), valor por jugador, cupos ocupados y lista numerada con estado de pago (`⏳ Pendiente`, `🧾 En revisión`, `✅ Pagado`).
- `!voy` *(o `!voy Nombre`)* — Crea el jugador si no existe, reserva cupo atómicamente en estado `pendiente` y le envía por mensaje privado el alias configurado (`ALIAS_PAGO`).
- `!baja` — Libera el cupo (reabriendo el partido si estaba `completo`). Si faltan menos de 24 horas (`HORAS_LIMITE_BAJA`), suma `+1` a `bajas_tardias` del jugador.
- **Imagen o PDF por chat privado** — Si el jugador tiene una inscripción pendiente, guarda el archivo y cambia su estado a `por_revisar`.
