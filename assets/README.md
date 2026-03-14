# Asset Pipeline (WebP + Manifest)

Alle neuen visuellen/sound Assets werden ueber `assets/manifest.json` registriert.

## Bilder

- Pillen: `assets/images/pills/*.webp`
- Packungen: `assets/images/packs/*.webp`
- Hazards: `assets/images/hazards/*.webp`

## Audio

- Musik: `assets/audio/music/base.(ogg|mp3)` und `assets/audio/music/intense.(ogg|mp3)`
- SFX: `assets/audio/sfx/*.ogg|*.mp3`

## Neue Pille hinzufuegen

1. WebP ablegen (z. B. `assets/images/pills/my_pill.webp`).
2. In `manifest.json -> pills` Eintrag anlegen:

```json
{
  "id": "my_pill",
  "label": "My Pill",
  "type": "pill",
  "gameplayType": "myPillType",
  "image": "./assets/images/pills/my_pill.webp",
  "scale": { "w": 2.1, "h": 1.0 },
  "sliceProfile": "capsule",
  "weight": 2,
  "spawn": { "min": 24, "max": 40, "weight": 2 }
}
```

`gameplayType` kann ein neuer Typ sein (wird direkt als Bild gerendert) oder ein bestehender Fallback-Typ.

## Haeufigkeit (Weight)

- Du kannst die Spawn-Haeufigkeit pro Pille direkt im Manifest steuern.
- Unterstuetzt werden:
  - `spawn.weight` (priorisiert)
  - `weight` (Fallback)
- Hoeheres Gewicht = kommt oefter vor.

## Neue Packung + Rush

1. Packung unter `packs` eintragen inkl. `rushKey`.
2. Unter `rushProfiles` denselben Key anlegen und `allowedPills` setzen.

Damit steuert das Manifest komplett, welche Packung welchen Rush startet.
