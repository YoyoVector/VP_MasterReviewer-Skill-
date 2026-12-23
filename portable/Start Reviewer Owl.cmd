@echo off
setlocal
if not exist "%~dp0runtime\node\node.exe" (
  echo Use the extracted Reviewer Owl Portable release folder.
  pause
  exit /b 1
)
"%~dp0runtime\node\node.exe" "%~dp0src\server.mjs" --open
if errorlevel 1 pause
