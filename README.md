# Raumblick

3D-Grundriss-Karte für Home Assistant. Ein Tipp auf einen Raum: Die Kamera fliegt hinein, und in der Ecke stehen sofort die Lampen und Geräte.

Den Grundriss liest die Karte aus [NeonPlan 3D](https://github.com/Mastershort/neonplan3d), falls es installiert ist. Sonst zeigt sie ein einfaches Raster aus den Bereichen von Home Assistant.

## Karte

```yaml
type: custom:raumblick-card
hoehe: 520
ecke: rechts-oben
```

Alle Einstellungen stehen oben in `raumblick-card.js`.
