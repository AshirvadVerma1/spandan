@echo off
cd /d "%~dp0backend"
echo Installing/Checking faster-whisper...
python -m pip install -r requirements.txt
echo.
echo Starting the transcription service on http://127.0.0.1:3003 (first start downloads the model, give it a few minutes)
python transcription_server.py
pause
