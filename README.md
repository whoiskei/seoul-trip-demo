# seoul-trip-demo

A trip planner for two people that runs in a phone browser and can be added to the Home Screen. It has a day-by-day plan, a map, nearby places, shared lists and a spending log that works out who owes whom.

I built the original for a real trip and it stays private. This copy uses made-up people, plans and spending. The landmarks are real, but the restaurants, café, hotel and shops are not, and opening hours are samples.

## Run it

```
cd web
python3 -m http.server 8765
```

Open http://127.0.0.1:8765. There is no build step. Changes are saved in your browser only.

## What it does

- **Plan:** each day's stops in order, with opening hours and things to watch out for.
- **Map and Nearby:** filter by type or open now, and on the map also by area and who suggested it. Opening hours are worked out in Seoul time, including afternoon breaks and places that close after midnight.
- **Lists and Spend:** to-dos, packing and spending in won, with a 50/50 split.
- **Info:** currency converter, day-trip routes and Korean phrases to show staff.
- **Directions:** open the Naver Map app on a phone, or its website on a computer.
- **Weather:** a daily forecast appears in the plan about two weeks before the trip.
- **Offline:** the app and any map tiles you have already seen still load without signal. Edits queue on the phone until it reconnects.

## Sharing between two phones

`apps-script/Code.gs` is an optional backend that stores everything in a Google Sheet. To use it, set your own sheet ID and a long random token, deploy it as a web app, then put its URL and the same token in `CONFIG` in `web/app.js`.

The sheet needs two tabs to start with. The script adds the others itself.

- `Places`: one row per place, with the same column names as the entries under `places` in `web/snapshot.json`.
- `Itinerary`: the rows under `itinerary` in the same file, starting with the header row.

The token ends up in the browser, so anyone who can open your copy can read and change the sheet. That is fine for a shopping list. Don't put anything sensitive in it, and never commit a real token.

## Not included

- Naver place search and photos, which relied on an unofficial source.
- The store list. The map shows six sample shops instead.

Map data © OpenStreetMap contributors. Weather by Open-Meteo. Exchange rates by ExchangeRate-API.

Written with Claude Code.
