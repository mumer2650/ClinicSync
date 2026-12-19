@echo off
setlocal enabledelayedexpansion
pushd "%~dp0"

echo ============================================
echo   ClinicSync - Project Setup
echo ============================================

if not exist ".env" (
    echo [1/4] Creating .env from .env.example...
    copy ".env.example" ".env" >nul
    echo       Remember to add GEMINI_API_KEY and TAVILY_API_KEY to .env
) else (
    echo [1/4] .env already exists, skipping copy.
)

if not exist "backend\venv\Scripts\python.exe" (
    echo [2/4] Creating Python virtual environment in backend\venv...
    python -m venv backend\venv
    if errorlevel 1 (
        echo ERROR: Failed to create Python virtual environment.
        popd
        pause
        exit /b 1
    )
) else (
    echo [2/4] backend\venv already exists.
)

echo [3/4] Installing backend dependencies and seeding SQLite database...
backend\venv\Scripts\python.exe -m pip install -r backend\requirements.txt
if errorlevel 1 (
    echo ERROR: Failed to install backend dependencies.
    popd
    pause
    exit /b 1
)

set "PYTHONPATH=%~dp0backend"
backend\venv\Scripts\python.exe -m app.db.seed_db
if errorlevel 1 (
    echo ERROR: Failed to seed SQLite database.
    popd
    pause
    exit /b 1
)

echo [4/4] Installing frontend dependencies...
pushd frontend
call npm install
if errorlevel 1 (
    echo ERROR: Failed to install frontend dependencies.
    popd
    popd
    pause
    exit /b 1
)
popd

echo.
echo ============================================
echo   Setup complete! Run run.bat to start.
echo ============================================
popd
pause
