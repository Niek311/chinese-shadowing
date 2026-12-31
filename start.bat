@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ====================================================
echo   NhaiVideo Studio - Offline Shadowing & Dictation
echo   Dang khoi dong tai http://127.0.0.1:8765
echo ====================================================
start "" http://127.0.0.1:8765
".venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port 8765
pause
