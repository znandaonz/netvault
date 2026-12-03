# NetVault NOC — Python 3.11 + FastAPI + PostgreSQL + Celery Backend

Production backend for NOC device inventory, encrypted SSH/SNMP credential storage, 120-second Celery Beat polling (`Netmiko` + `pysnmp`), threshold alerting (`CPU > 90%`, `Memory > 90%`, interface down, timeouts), and versioned configuration backups with unified diffs.

## Project Structure

```
python_backend/
├── .env.example
├── README.md
├── requirements.txt
├── schema.sql
├── app/
│   ├── __init__.py
│   ├── config.py
│   ├── database.py
│   ├── main.py
│   ├── collectors/
│   │   └── network_collector.py
│   ├── models/
│   │   ├── entities.py
│   │   └── schemas.py
│   ├── routes/
│   │   ├── alerts.py
│   │   ├── auth.py
│   │   └── devices.py
│   ├── services/
│   │   ├── auth_service.py
│   │   ├── crypto_vault.py
│   │   ├── diff_service.py
│   │   └── polling_service.py
│   └── tasks/
│       └── celery_app.py
└── tests/
    └── test_polling.py
```

## Quick Start

1. **Create virtual environment & install dependencies**
   ```bash
   cd python_backend
   python3.11 -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   ```

2. **Configure environment variables**
   ```bash
   cp .env.example .env
   python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   # Paste the Fernet key into CREDENTIAL_ENCRYPTION_KEY and a random 32+ char string into JWT_SECRET
   ```

3. **Initialize PostgreSQL**
   ```bash
   psql "$DATABASE_URL" -f schema.sql
   ```

4. **Start FastAPI API server**
   ```bash
   uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
   ```

5. **Start Celery worker and 120s Beat scheduler (separate terminals)**
   ```bash
   celery -A app.tasks.celery_app:celery_app worker --loglevel=info
   celery -A app.tasks.celery_app:celery_app beat --loglevel=info
   ```

6. **Run polling & diff unit tests**
   ```bash
   pytest -v
   ```
