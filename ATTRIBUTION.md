# Atribución de Datos y Licencias

Este proyecto es 100 % estático, funciona sin servidores propios ni de terceros y procesa la ubicación del dispositivo exclusivamente en local.

## 1. Sustratos Marinos (Capa Geológica)
* **Fuente:** EMODnet Geology — *Seabed Substrate 1:250k* (compilación regional IGME / IEO-CSIC para la costa de Asturias).
* **Licencia:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
* **Transformación:** Recorte geográfico al litoral asturiano, simplificación de atributos y redondeo de coordenadas a 5 decimales.

## 2. Cartografía Base Offline (Tierra, Costa y Vías)
* **Fuente de datos:** [OpenStreetMap](https://www.openstreetmap.org/copyright) — © Colaboradores de OpenStreetMap.
* **Licencia de datos:** [Open Database License (ODbL 1.0)](https://opendatacommons.org/licenses/odbl/).
* **Empaquetado vectorial:** [Protomaps](https://protomaps.com/) (extracto regional PMTiles de Asturias, licencia BSD-3).

## 3. Motor de Renderizado Local
* **MapLibre GL JS v4.7.1:** Licencia BSD-3-Clause (alojado localmente en `vendor/`).
* **PMTiles JS v3.2.0:** Licencia BSD-3-Clause (alojado localmente en `vendor/`).

## Aviso de Uso
La cartografía geológica a escala 1:250.000 tiene carácter exclusivamente orientativo para pesca recreativa desde costa y no es válida para navegación marítima.
