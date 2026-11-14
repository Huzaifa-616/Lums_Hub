# LUMS Hub

One Windows app for LMS, Zambeel, Outlook and Slack: deadlines, grades, classes, announcements and important messages in one place.

> **Status: Phase 1.** The full app works with **sample data**. Real accounts get connected in the next phases (LMS → Outlook → Slack → Zambeel).

## How to run it

**Easiest:** double-click **`Start LUMS Hub.bat`** in this folder.

**From a terminal** (in this folder):

```powershell
npm install      # only the first time
npm run dev      # starts the app with live reload (for development)
npm run build; npm start   # builds and runs the normal version
```

Closing the window keeps LUMS Hub running in the **system tray** (the icon near the clock) so deadline reminders still pop up. Right-click the tray icon and choose **Quit** to fully close it. You can turn this off in Settings.

## What's in Phase 1

- **Today**: greeting, stats, up-next deadlines, today's classes, recent grades, announcements, inbox highlights
- **Deadlines**: everything grouped into Overdue / Today / Tomorrow / This week…, with filters, search, mark-as-done and **your own to-dos**
- **Calendar**: weekly timetable plus deadlines and events
- **Courses**: one page per course with all its stuff in one place
- **Grades**: scores, class averages and a running weighted percentage
- **Inbox**: Outlook and Slack combined, with an "Important" filter
- **Settings**: theme (dark/light/system), Windows notification reminders (e.g. 1 day and 3 hours before), sync interval, tray behaviour, sample data on/off

## Where your data is stored

Only on this computer: `%APPDATA%\LUMS Hub\hub-data.json`. Nothing is sent anywhere else.

## Project layout

```
src/
  main/        Electron "back end": window, tray, notifications, data store, sync
    sources/   One file per platform (sample.ts now; lms.ts, outlook.ts... later)
  preload/     Safe bridge between the back end and the UI
  renderer/    React UI (pages/, components/)
  shared/      Data types used by both sides
```
