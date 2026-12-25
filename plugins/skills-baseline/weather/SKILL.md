---
name: weather
description: Get the weather now and the forecast for a place, with Open-Meteo.
---

Find the place's coordinates first:

    curl -s 'https://geocoding-api.open-meteo.com/v1/search?count=1&name=<place>'

Then ask for the weather there. `timezone=auto` gives times in the place's own zone:

    curl -s 'https://api.open-meteo.com/v1/forecast?latitude=<lat>&longitude=<lon>&timezone=auto&forecast_days=3&current=temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m&hourly=temperature_2m,precipitation_probability,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset'

`weather_code` is a WMO weather code. `forecast_days` goes up to 16. A forecast more than a few days ahead is a guess, so say so.

When you do not know where the owner is, ask, and keep the answer in memory.
