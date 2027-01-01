# Posterrama on your TV

The Posterrama app turns a TV or a TV stick into a Posterrama screen. It finds Posterrama in your house by itself, shows the posters without a browser around them, and comes back by itself after a power cut or a restart.

## Which TVs

- **TVs and sticks with Google TV or Android TV**, with Android 9 or newer.
- **Fire TV** with Fire OS 7 or newer. Newer sticks, from the Fire TV Stick 4K Select on, have **Vega OS** and cannot run Android apps, so not this one either. The TV shows which one it has under Settings > My Fire TV > About.

The app is not in the shops yet, so you put it on the TV yourself. That can be done with only the remote control.

## With only the remote control

1. Install the free app **Downloader** by AFTVnews from the shop of your TV.
2. **Only on a Fire TV:** open **Settings > My Fire TV > About** and press OK seven times on the name of the device. Go back, open **Developer options**, then **Install unknown apps**, and turn on Downloader.
3. Open Downloader and type `posterrama.app/tv`.
4. Press **Download**. On Google TV the TV asks whether Downloader may install apps: choose **Settings**, allow it, and go back.
5. Choose **Install**, and open **Posterrama**.

For a newer version, do the same again: the app keeps your server and its settings. The version is that of Posterrama itself, and the app works with older and newer servers too.

## With a computer: Google TV or Android TV

You need the file [posterrama-tv.apk](https://github.com/Posterrama/posterrama/releases/latest/download/posterrama-tv.apk) and a computer with [adb](https://developer.android.com/tools/releases/platform-tools), a small tool of Google.

1. On the TV, open **Settings > System > About** and press OK seven times on **Android TV OS build**. On some TVs, About is under **Device Preferences**.
2. Go back one step, open **Developer options** and turn on **USB debugging**, or **Wireless debugging** when it is there.
3. On the computer, connect to the TV. Its address is in Settings > Network.

    ```bash
    adb connect 192.168.1.30:5555
    ```

    With **Wireless debugging**, choose “Pair device with pairing code” on the TV first. Then type `adb pair` with the address and code that it shows, and after that `adb connect` with the address on the page before it.

4. Say yes to the question on the TV, and install the app:

    ```bash
    adb install -r posterrama-tv.apk
    ```

5. Open **Posterrama** on the TV. Turn debugging off again when you are done.

## With a computer: Fire TV

1. Open **Settings > My Fire TV > About** and press OK seven times on the name of the device.
2. Go back one step, open **Developer options** and turn on **ADB debugging**.
3. On the computer:

    ```bash
    adb connect 192.168.1.30:5555
    adb install -r posterrama-tv.apk
    ```

4. Say yes to the question on the TV, open **Posterrama** under your apps, and turn ADB debugging off again.

## The first time

The app shows every Posterrama that it finds. Choose yours with OK. When it finds none, type the address, such as `192.168.1.20`. Port 4000 is tried by itself.

After that the TV shows the posters with the card **Connect this screen**. Scan the code with your phone, or choose “Add a screen” under Screens in Posterrama and type the code on the TV. From then on you give the TV its name and settings in Posterrama, like every other screen.

Does the TV hang upright, like a film poster? On the first pages of the app the Up button turns the picture. Later it is in the menu, under **Turn the picture**.

Posterrama has to run on the same network as the TV. Without `https://` the app only opens addresses in your own house, or through a VPN to it.

## With the remote control

| Key                                       | What it does                            |
| ----------------------------------------- | --------------------------------------- |
| Left and right                            | Previous and next poster                |
| OK, or play/pause                         | Pause, also the trailer, and go on      |
| Up or down, the menu key, or OK held down | The menu                                |
| Back                                      | Closes the menu, or else leaves the app |

In the menu you see which screen this is. You can load the posters again and choose another server.

**Stay on all the time** keeps the posters on. The app asks this once, after you chose your server. Without it, the TV goes to its own screensaver after a while, as with every app. The picture moves one dot every half a minute, which lowers the risk of burn-in. Let the posters change too: a picture that stays for weeks can still leave a mark. A screen that had the app before this choice was there stays on, as it did.

**Start with the TV** opens the posters after the TV was started. Since Android 10 the TV asks you to allow this, under “Display over other apps”. The list there can take a few seconds to fill. Not every TV has that setting. A TV that only sleeps goes on where it was, without this.

## As a screensaver

Choose **Use as screensaver** in the menu, and then Posterrama in the settings of the TV. Open the app once first, to choose your server.

Google TV and Fire TV mostly show no other screensavers than their own in their settings. On many of them it can be done with a computer:

```bash
adb shell settings put secure screensaver_components app.posterrama.tv/.PosterDream
adb shell settings put secure screensaver_enabled 1
adb shell settings put secure screensaver_activate_on_sleep 1
```

To go back to the one of the TV:

```bash
adb shell settings delete secure screensaver_components
```

## When it does not work

- **It does not find Posterrama.** Is the TV on the same network, and not on a guest network? In Docker, Posterrama cannot say where it is; the app then only finds it on port 4000. Typing the address always works.
- **“The posters will be right back”.** The TV cannot reach Posterrama. It keeps trying, and also looks whether Posterrama got another address.
- **You do not want Posterrama to say where it is.** Turn off “Let TVs find Posterrama” under System > Address and network.

## Build it yourself

You need Java 21 and the Android SDK. In `apps/android-tv`:

```bash
./gradlew testDebugUnitTest assembleDebug
```

The file is then in `app/build/outputs/apk/debug`. With a TV or emulator connected, `./gradlew connectedDebugAndroidTest` also tries whether the app finds a server on the network. Sign the one that you give to others with your own key, and always the same one: a TV refuses an update with another key.
