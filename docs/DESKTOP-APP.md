# Posterrama for Mac and Windows

Posterrama as a normal program: no terminal, no Docker, nothing else to install. It runs on macOS
(Apple silicon and Intel) and on Windows 10 and 11 (64-bit).

## Start

**Mac:** open the `.dmg`, drag Posterrama to Applications and open it.

**Windows:** open the `.exe`. Windows asks whether Posterrama may use the network. Allow it for
private networks, otherwise a TV cannot reach it.

## The first time you open it

The program is not registered with Apple or Microsoft, so your computer stops it once. Download it only from
the [releases of Posterrama](https://github.com/Posterrama/posterrama/releases).

**Mac:**

1. Open Posterrama. The Mac says that it cannot check it. Choose **Done**, not the trash.
2. Open **System Settings > Privacy & Security** and scroll down to **Security**.
3. Click **Open Anyway** next to Posterrama, and type the password of your Mac. The button is there for about
   an hour after step 1.

**Windows:** when a blue window says that Windows protected your PC, click **More info** and then **Run
anyway**.

After that it opens like any other program.

## Set it up

Posterrama opens in a window of its own. The first time you choose a name and a password there. Then you
connect Plex, Jellyfin or another source.

Close the window whenever you like: your screens go on. Posterrama stays behind its icon, in the menu bar at
the top of a Mac or next to the clock of Windows, where it can be behind the small arrow.

A Mac also asks whether Posterrama may find devices on your local network. Allow it: that is how it gets
your posters.

## The menu

Click the icon on a Mac. On Windows a click opens Posterrama, and the right button gives the menu:

- **Open Posterrama**: the window with your screens and all settings.
- **Open in the browser**: the same pages in your own browser.
- **Address for a TV**: open this address in the browser of the TV, or scan the code with a phone or tablet.
- **Show posters on this computer**: full screen, on every display you choose. Press Esc to stop. A display
  you have chosen shows posters again the next time Posterrama starts.
- **Start when the computer starts**.
- **Keep the computer awake**: a TV shows nothing new while this computer sleeps, so this is on. The
  computer still sleeps when you close the lid of a laptop.
- **Take over from another Posterrama**: see below.
- **Open the folder with my files**.
- **Check for a newer version**.
- **Quit Posterrama**: also stops the posters on your TVs.

Opening the program again while it runs brings back the window.

## Take over from another Posterrama

Do you already use Posterrama on a server or in Docker? Copy its folder to this computer, or only one of the
folders in `backups/config`. Choose **Take over from another Posterrama** and select that folder. The
settings, the screens, the login and the licence of Front Row come along. What you had here is kept as a
backup that you can put back in the admin.

Posters and films of your own do not come along. Copy the folder `media` to the folder with your files
yourself.

Stop the old Posterrama afterwards, and open the new address on your TVs.

## Where your files are

- **Mac:** `~/Library/Application Support/Posterrama/Data`
- **Windows:** `%LOCALAPPDATA%\Posterrama\Data`

Nothing of yours is inside the program itself, so a newer version or a new installation keeps everything. If
you remove the program, this folder stays.

## Newer versions

Posterrama looks once a day, and then says in the menu that there is a newer version. It never installs one
without asking. The admin does not update the program: the menu does.

Do you have Front Row? Fill in your licence in the admin, under System, Front Row. It works here as it does on
a server, and it renews itself, apart from the program.

## When something is wrong

- **A TV cannot open the address.** Is the TV on the same network as this computer? On Windows, allow
  Posterrama in the firewall for private networks.
- **Another port.** If port 4000 is in use by another program, Posterrama takes 4010, 4020 and so on, and says
  so. Open the new address on your TVs.
- **Posterrama does not start.** After five attempts it stops trying and shows what went wrong. When a part of
  the program is missing, download it again and put it in the place of the old one. **Show the log** opens the
  whole story: `Data/logs/program.log`.
- **Motion posterpacks** need FFmpeg, which is not part of the program.
