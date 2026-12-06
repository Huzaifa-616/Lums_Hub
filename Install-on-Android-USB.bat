@echo off
title LUMS Hub - Wired USB Android Installer
setlocal
set "ADB=%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe"
set "APK=%~dp0android\app\build\outputs\apk\debug\app-debug.apk"
if not exist "%APK%" set "APK=%USERPROFILE%\Desktop\LUMS-Hub.apk"

echo.
echo ====================================================
echo   LUMS Hub - Wired USB Installer for Android
echo ====================================================
echo.

if not exist "%APK%" (
  echo [ERROR] Could not find LUMS Hub APK at:
  echo   %APK%
  pause
  exit /b 1
)

if not exist "%ADB%" (
  echo [ERROR] Could not find adb.exe at:
  echo   %ADB%
  pause
  exit /b 1
)

:check_device
echo Checking for Android phone connected via USB...
"%ADB%" start-server >nul 2>&1
"%ADB%" devices
echo.
"%ADB%" devices | findstr /R /C:"	device$" >nul
if errorlevel 1 (
  echo No authorized Android phone detected yet.
  echo.
  echo   1. Plug your Android phone into your laptop with a USB cable.
  echo   2. On your phone: Settings ^> About Phone ^> tap "Build Number" 7 times.
  echo   3. Settings ^> Developer Options ^> turn ON "USB Debugging".
  echo   4. Tap "Allow" on the USB Debugging popup on your phone screen.
  echo.
  pause
  goto check_device
)

echo Phone detected! Installing LUMS Hub natively over USB...
"%ADB%" install -r "%APK%"
if errorlevel 1 (
  echo.
  echo [ERROR] Installation failed. Make sure "Install via USB" is allowed on your phone.
  pause
  exit /b 1
)

echo.
echo [SUCCESS] LUMS Hub is now installed on your Android phone!
echo Launching LUMS Hub on your phone...
"%ADB%" shell monkey -p pk.lums.hub -c android.intent.category.LAUNCHER 1 >nul 2>&1
echo.
pause
