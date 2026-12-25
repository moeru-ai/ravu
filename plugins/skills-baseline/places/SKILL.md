---
name: places
description: Find a place, what is near it, and how far it is on foot, by bike or by car, with OpenStreetMap.
---

These are free public services. Each request names RAVU in its User-Agent, as their rules ask. Send at most one a second, and never in a loop.

## Find a place

    curl -s -A 'RAVU (https://github.com/moeru-ai/ravu)' 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=<place>'

Add `&countrycodes=jp` or a city to the query when a name is common. From coordinates back to an address:

    curl -s -A 'RAVU (https://github.com/moeru-ai/ravu)' 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=<lat>&lon=<lon>'

## What is near

Overpass finds features by OpenStreetMap tag within a radius in metres:

    curl -s -A 'RAVU (https://github.com/moeru-ai/ravu)' --data-urlencode 'data=[out:json][timeout:25];nwr(around:800,<lat>,<lon>)[amenity=cafe];out center 20;' https://overpass-api.de/api/interpreter

Common tags: `amenity=cafe|restaurant|pharmacy|toilets|atm`, `shop=convenience|supermarket`, `leisure=park`, `tourism=attraction|museum`, `railway=station`. Each result's `tags` hold its name and often `opening_hours`. If the reply is not JSON, the server is busy. Try again a minute later.

## How far

Coordinates go as `<lon>,<lat>`, longitude first. The profile is `routed-foot`, `routed-bike` or `routed-car`:

    curl -s -A 'RAVU (https://github.com/moeru-ai/ravu)' 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/<lon>,<lat>;<lon>,<lat>?overview=false'

`distance` is in metres and `duration` in seconds. These routes have no public transport. For a train or a bus, say so and give the walk to the station.
