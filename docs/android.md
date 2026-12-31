# Android app

`apps/android` is a small Android app that shows Finora full screen. The pages, the calculations and the records are those of the server, so a new version of Finora reaches the app without an update. The app needs a connection to the server.

## What it adds

| Part          | How                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Links         | Only pages of its own server open inside. Web, mail, phone and authenticator links open in other apps                               |
| Files         | Reports and spreadsheets are saved where the person chooses, and uploads use Android's file picker                                  |
| Printing      | Android's print screen, which can also make a PDF                                                                                   |
| Back button   | Closes an open panel, then goes a page back, and leaves the app from Home                                                           |
| Colors        | The bars of the phone follow the theme chosen in Finora                                                                             |
| No connection | Its own page with a button to try again                                                                                             |
| Starting      | Shows its own loading screen until Finora has answered. A server that was asleep gets 90 seconds, and pages of its host stay hidden |
| Reminders     | Asks the server once a day, at about 8 in the morning, and shows new notifications of Finora on the phone, without amounts          |
| Privacy       | Nothing goes into Android's backup, and from Android 13 the list of recent apps shows no picture of the contents                    |

The pages talk to it through `apps/web/src/lib/native.ts`. Only pages of the server the app was built for can do so.

## Reminders

`ReminderJob` uses the sign-in of the app and needs no other service. Android decides the exact moment, and may wait until the phone is in use. Without an answer it tries again after 10 minutes and later, but never shows anything between 21:00 and 8:00. The daily check counts as use, so a sign-in on the phone does not end after a week without opening the app. It still ends after 30 days, and the app then says once that reminders have stopped.

To see one now, on a test phone: `adb shell cmd jobscheduler run -f io.github.pedroadesantez.finora.debug 1` (or `2`, they take turns).

Some phones, such as those of Infinix, freeze an app seconds after it leaves the screen and hold back everything it planned until it is opened again. No battery or auto-start setting changed that on the phone it was tried on. There, use **Email me reminders** in Preferences instead.

## Try it on a phone

You need the Android SDK, Java 17 or newer, and a phone with USB debugging on.

```sh
pnpm build
adb reverse tcp:4000 tcp:4000            # the phone's localhost:4000 is now this computer
cd apps/android
./gradlew installDebug
```

Start the built Finora on port 4000 with `APP_ORIGIN=http://localhost:4000` and `WEB_DIST` set to the full path of `apps/web/dist`. The test app is called **Finora (test)** and works only while the cable is connected.

`./gradlew testDebugUnitTest lintDebug` runs its checks.

## Make a release

The address of the server is part of the app, and it must be `https`:

```sh
./gradlew assembleRelease -PfinoraUrl=https://finora.example.com
```

The result has to be signed with your own key before a phone accepts it. Keep that key: Android takes updates only with the same one.

## Not built yet

Unlocking with a fingerprint, notifications the moment something happens, use without a connection, and opening emailed links in the app instead of the browser.
