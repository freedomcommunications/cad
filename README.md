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
4. **Dispatch:** new units start out of service, so make one available with `AV M1`.

## Commands it starts with

Change any of these, or add your own, under Admin, Commands. Units leave out the unit name, so a crew just types `ER`.

| Type | What it does |
|---|---|
| `NC MED 100 Main St, chest pain` | New call. A crew that creates one goes straight onto it, on scene |
| `D .12 M1 E1` | Dispatch M1 and E1 to call 12 |
| `ER M1` | Enroute |
| `OS M1` | On scene |
| `TR M1 General Hospital, 1200` | Transport, with destination and starting mileage |
| `TA M1 1207` | At destination, with ending mileage |
| `AV M1` | Available, clears the unit from its call. The call closes when its last unit clears |
| `BSY M1 fuel` / `OOS M1 repair` | Busy / out of service |
| `M .12 gate code 44` or `M EMA1 gate code 44` | Add a note to call 12, or to the call EMA1 is on. `N` works too |
| `PRI .12 1`, `TYP .12 MVA`, `ADR .12 9 Elm St` | Change priority, type or address |
| `UV .12 Out of county` | Unverify an address, so the call can be dispatched anyway |
| `X .12 Transported` | Close a call |
| `RO .12` | Reopen a closed call. It goes to Pending calls, marked Reopened |
| `IHQ .12` | Pull up a call by number, open or closed |
| `IHQ 12 Oak St` | Find every call at an address |
| `UHQ EMA1` | Find every call a unit was on |
| `PR .12` | Print a call |

Double-click a call and `D .12` is typed for you, along with any units you've picked. Press Enter to send it.
Put a dot before the call number to be exact. If a call is selected, you can leave its number out.
Add dates to `IHQ` or `UHQ` to narrow them: `IHQ 12 Oak St from 12/1 to 12/15`, `UHQ EMA1 12/15` for one day, `UHQ EMA1 from 12/1` for everything since. Leave the year off for the most recent one. `today` and `yesterday` work too.
`IHQ` and `UHQ` open in a message window you can move and resize, so the call you're working stays put. Esc closes it.
Keys: F2 starts a new call, Esc jumps to the command line, the up arrow brings back earlier commands, `?` lists commands.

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
