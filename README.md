# Advanced CAD

Self-hosted computer aided dispatch. Web screens for dispatchers, units and admins.

This is an early version for personal use, training and testing. Do not rely on it for real emergency dispatch.

## Install on Ubuntu Server

Sign in to the server and run:

    curl -fsSL https://github.com/freedomcommunications/cad/releases/latest/download/get.sh -o get.sh && sudo bash get.sh

It asks for a port, an admin username and a password, then installs the database and everything else.

## Update

Open **Admin, Updates** and press the button. Your data is backed up first, and if the new version doesn't start, the previous one is put back.

## Publish a new version

Push your changes, then push a tag like `v1.0.1`. GitHub tests it, builds it and publishes the release. The tag is the version number.

## First steps

1. **Admin, Map:** choose your state and county, then Download county. This gets the street map, satellite photos and address list.
2. **Admin, Units:** add your units.
3. **Admin, Users:** add logins and choose roles. Then approve people for each unit, here or under **Units**. After signing in, crews are asked which unit they're on and only see the ones they're approved for.
4. **Admin, Boxes** (optional): choose which units get picked for an area, an address or a street.
5. **Dispatch:** units start logged out. Log one in with `L M1`, or have its crew sign on.

## Commands it starts with

Change any of these, or add your own, under Admin, Commands. Units leave out the unit name, so a crew just types `ER`.

| Type | What it does |
|---|---|
| `NC MED 100 Main St, chest pain` | New call. A crew that creates one goes straight onto it, on scene |
| `D .12 M1 E1` | Dispatch M1 and E1 to call 12 |
| `ER M1` | Enroute |
| `OS M1` | On scene |
| `TR M1 General Hospital, 1200` | Transport, with destination and starting mileage |
| `TRC M1 1207` | Transport complete, with ending mileage. `TA` works too |
| `TRGW M1` | An example of your own transport command. Add one per hospital under Admin, Commands, Add transport place. It changes the unit's address to that place |
| `CL M1 50 Birch Rd` | Change where M1 is, without changing its call's address or starting a transport. Crews type `CL 50 Birch Rd`. It shows until the unit is dispatched, goes enroute or on scene, transports or logs out. `CL M1` alone removes it |
| **Clear** button, or `CLR TRN` | For crews: clears their unit with a dispo. The call closes when the last unit clears |
| `P M1` | Preempt: takes a unit off its call. The call stays open, and goes back to Pending dispatch if no units are left |
| `L M1` | Log a unit in. It shows in the list, available |
| `LO M1` | Log a unit out. If its crew is signed on, send it twice to force them out. If the unit is on a call, it's set to log off when it clears or is preempted. `L M1` cancels that |
| `UAD M1 fuel` | Unable to dispatch, moves the unit to the Busy list. `L M1` brings it back |
| `OOS M1 repair` | Out of service |
| `M .12 gate code 44` or `M EMA1 gate code 44` | Add a note to call 12, or to the call EMA1 is on. `N` works too |
| `CHG .12` or `CHG EMA1` | Change a call. Boxes open with what's there now: address, type, priority and the rest. One line works too: `CHG .12 50 Birch Rd, MVA, 1` |
| `UV .12 Out of county` | Unverify an address, so the call can be dispatched anyway |
| `C M1 TRN` | Clear M1 off its call with a dispo and an optional comment. Other units stay on, and the call closes when the last one clears. Name several with `C M1 E1 TRN` |
| `C .12 TRN went by EMA1` | Close call 12 and clear every unit on it. Set up dispos under Admin, Dispositions |
| `RO .12` | Reopen a closed call. It goes to Pending calls, marked Reopened |
| `IHQ .12` | Pull up a call by number, open or closed |
| `IHQ 12 Oak St` | Find every call at an address |
| `UHQ EMA1` | Find every call a unit was on |
| `PR .12` | Print a call |

Double-click a call and it opens in a window, with `D .12` typed for you along with its box's units or any you've picked. Press Enter to send it.
**Boxes:** set these up under Admin, Boxes. A box covers any mix of areas drawn on the map, exact addresses and streets (all of one, or a range of house numbers), and lists the units to pick. It can pick different units for some incident types. Double-click a waiting call in a box, press Dispatch, or type `D .12` and Enter, and its units go on the command line. Nothing is sent until you press Enter. Units that are busy or logged out are left off, and you're told which. If you pick units yourself first, yours are used. When boxes overlap, an exact address wins, then a street, then the smallest area.
Put a dot before the call number to be exact. If a call is selected, you can leave its number out.
Add dates to `IHQ` or `UHQ` to narrow them: `IHQ 12 Oak St from 12/1 to 12/15`, `UHQ EMA1 12/15` for one day, `UHQ EMA1 from 12/1` for everything since. Leave the year off for the most recent one. `today` and `yesterday` work too.
`IHQ` and `UHQ` open in a message window you can move and resize, so the call you're working stays put. Esc closes it.
**Tab boxes:** type a command and press Tab to get a box for each part, such as `C`, Tab, call number, Tab, dispo, Tab, comment. `IHQ` opens boxes for dates, type, location, caller, phone, dispo, priority, comments and more, and `UHQ` for unit, dates, group, crew, vehicle and radio. Fill in only the ones you need. Enter sends, Esc goes back.
Logged-out units don't show in the unit list. `M` means the crew is signed on from the website or an app, and `*` means it's also sending GPS.
**Call entry:** press New call or F2. It's a window you can move, and the command line keeps working while it's open. It warns you if there's already an open call at that address.
Keys: F2 opens call entry, Esc jumps to the command line, the up arrow brings back earlier commands, `?` lists commands.

## Good to know

- Every action is stamped by the server. The call timeline can be added to but not edited or erased.
- If a unit loses its signal, its updates wait on the device and send later with the time they really happened.
- Without https, browsers don't share GPS, and a unit page that is closed while offline can't be reopened until the signal is back.
- Once the county's addresses are loaded, a call's address has to verify before it can be dispatched. House numbers are checked against each block's range from the US Census, so a number can verify even if no house has it. Load your county's own address list for exact houses.
- Satellite photos are from the USDA and USGS. The ready-made tiles show roughly 6 to 8 feet per pixel.
- Map data is © OpenStreetMap contributors, prepared by Protomaps.

## Included work

See [THIRD-PARTY.md](THIRD-PARTY.md) for the maps, fonts and libraries this uses.

Do not post real call records, screenshots of real calls, or database backups in issues.
