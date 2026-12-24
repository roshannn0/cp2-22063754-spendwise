# PredictiveBudgetingApp

An explainable AI predictive budgeting prototype for university students.

## What is included

- Expo React Native mobile app for Android and iOS.
- FastAPI backend with typed request/response models.
- PostgreSQL persistence through SQLAlchemy.
- Forecasting, anomaly-review, evidence, and recommendation services.
- Local device notifications through Expo Notifications and in-app attention cards.
- Data export, deletion, retention information, and model transparency screens.
- Docker Compose for the backend and database.

## Quick start

1. Install Docker Desktop, Node.js 20.19+, and VS Code.
2. Open this folder in VS Code.
3. Docker Compose provides defaults. Keep local overrides in the root `.env` and copy `frontend/.env.example` to `frontend/.env` to configure the mobile connection.
4. Start the backend and database:

   ```powershell
   docker compose up -d --build
   ```

5. In a second terminal, start the Expo app:

   ```powershell
   cd frontend
   npx --no-install expo start --lan --clear
   ```

6. Press `a` for an Android emulator or scan the QR code with Expo Go. For a physical phone, set `EXPO_PUBLIC_API_URL` in `frontend/.env` to the computer's LAN IP.

## Running on restrictive campus Wi-Fi

Campus networks often block direct device-to-device connections. Use the Expo tunnel for the JavaScript bundle:

```powershell
cd frontend
npm run start:tunnel
```

Scan the tunnel QR code in Expo Go. Keep the backend running with Docker in a separate terminal.

Before opening the app, test the backend from the iPhone browser using the Wi-Fi IPv4 address of this computer:

```text
http://<computer-wifi-ip>:8000/api/health
```

The page must return JSON containing `"status":"ok"`. If this page times out on campus Wi-Fi, the university is blocking device-to-device traffic. Expo's tunnel can load the app bundle, but it cannot make the private FastAPI address reachable; use the personal-hotspot network or a separate approved backend tunnel in that case.

For ordinary home Wi-Fi or a personal hotspot, use LAN mode instead:

```powershell
cd frontend
npm run start:lan
```

## Active budget behavior

Spendwise keeps one active recurring budget per user. Choose a monthly or weekly cadence during onboarding, then change the amount or cadence later from Settings. The active period advances automatically, and the dashboard graph, forecast, missions, Entries screen, anomaly review, and insights all use entries from that same active budget period. Older entries remain historical data and are not counted in a new period.

## Prototype boundaries

This version uses one local demo user. It does not connect to banks or execute payments. Model output is decision support, not financial advice. Anomaly scores are review signals, not fraud decisions.
