@echo off
pushd "%~dp0"

if not exist "backend\venv\Scripts\activate.bat" (
    echo ERROR: backend\venv not found. Please run setup.bat first.
    popd
    pause
    exit /b 1
)

if not exist "frontend\node_modules" (
    echo ERROR: frontend\node_modules not found. Please run setup.bat first.
    popd
    pause
    exit /b 1
)

echo Starting ClinicSync Backend (http://localhost:8000)...
start "ClinicSync Backend" cmd /k "cd /d "%~dp0backend" && call venv\Scripts\activate.bat && uvicorn app.main:app --reload --port 8000"

echo Starting ClinicSync Frontend (http://localhost:5173)...
start "ClinicSync Frontend" cmd /k "cd /d "%~dp0frontend" && npm run dev"

echo Both servers launched in separate windows.
popd
