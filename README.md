# CF Pacer

Codeforces rounds go wrong in a familiar way: forty minutes sink into problem B and you never get to D. CF Pacer puts the pace on the bar next to your screen, so you notice in time.

Put your handle in the settings and forget about it. The bar finds the next round and counts down to it. Once the round starts, the front shows which problem you should be on and how long it has left: green while you are on plan, red once you are over. A thin bar below covers the whole round and marks every solve. Each problem gets time by its points, 10 minutes per 500 by default. After the round the bar shows your rating change as soon as Codeforces posts it.

Virtual contests work too: put the contest number in the settings and press Start on the bar when you start on Codeforces.

![CF Pacer on the BUSY Bar](screenshots/front-live@8x.png)

## Settings

- **Codeforces handle**.
- **Contest number**: 0 for live contests; for a virtual contest, the number from its link.
- **Minutes per 500 points**: 10 by default, so a 500-point task gets 10 minutes and a 1500-point task gets 30. Rounds without points count the first task as 500, the second as 1000 and so on.
- **Animated background**: matrix rain behind the contest screen.

## Data

The public Codeforces API, at most one request every few seconds. The bar cannot see which rounds you registered for (the API does not tell), so it follows the next round; once you submit in a running round, it follows that one.

## License

MIT
