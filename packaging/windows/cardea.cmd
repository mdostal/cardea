@echo off
rem cardea.cmd (PANT-3726): the cardea command of the Windows bundle. It runs the Node next to it, never another.
setlocal
"%~dp0node\node.exe" "%~dp0app\apps\receptionist\dist\cli\main.js" %*
exit /b %ERRORLEVEL%
