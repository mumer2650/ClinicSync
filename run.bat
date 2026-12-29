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
start "ClinicSync Backend" /D "%~dp0backend" cmd /k "call venv\Scripts\activate.bat && python -m uvicorn app.main:app --reload --port 8000"

echo Starting ClinicSync Frontend (http://localhost:5173)...
start "ClinicSync Frontend" /D "%~dp0frontend" cmd /k "npm run dev"

echo Both servers launched in separate windows.
popd
