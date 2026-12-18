# Atribución de Datos y Licencias

Este proyecto es 100 % estático, funciona sin servidores propios ni de terceros y procesa la ubicación del dispositivo exclusivamente en local.

## 1. Sustratos Marinos (Capa Geológica)
* **Fuente:** EMODnet Geology — *Seabed Substrate 1:250k* (compilación regional IGME / IEO-CSIC para la costa de Asturias).
* **Licencia:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
* **Transformación:** Recorte geográfico al litoral asturiano, simplificación de atributos y redondeo de coordenadas a 5 decimales.

## 2. Rugosidad Intermareal y Relieve Costero (MDT05)
* **Fuente:** Instituto Geográfico Nacional (IGN) / Centro Nacional de Información Geográfica (CNIG) — *Modelo Digital del Terreno de paso de malla 5 m (MDT05)* (© Instituto Geográfico Nacional).
* **Licencia:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
* **Transformación:** Derivación de zonas de alta rugosidad intermareal (`rugosidad_costa`, atributo `clase = 1`) para todo el litoral de Asturias y empaquetado vectorial offline en `data/asturias-detalle-costa.pmtiles` (zooms 10 a 15).

## 3. Cartografía Base Offline (Tierra, Costa y Vías)
* **Fuente de datos:** [OpenStreetMap](https://www.openstreetmap.org/copyright) — © Colaboradores de OpenStreetMap.
* **Licencia de datos:** [Open Database License (ODbL 1.0)](https://opendatacommons.org/licenses/odbl/).
* **Empaquetado vectorial:** [Protomaps](https://protomaps.com/) (extracto regional PMTiles de Asturias, licencia BSD-3).
* **Índice offline de topónimos:** `data/toponimos-costa.json` derivado de datos de OpenStreetMap (ODbL 1.0) / Protomaps.

## 4. Motor de Renderizado Local
* **MapLibre GL JS v4.7.1:** Licencia BSD-3-Clause (alojado localmente en `vendor/`).
* **PMTiles JS v3.2.0:** Licencia BSD-3-Clause (alojado localmente en `vendor/`).

## 5. Marea Astronómica Offline (Síntesis Armónica)
* **Método:** Síntesis armónica astronómica ejecutada localmente (`js/tide.js`, argumentos de equilibrio y factores nodales de Schureman/Doodson para $M_2, S_2, N_2, K_2, K_1, O_1, P_1, Q_1, M_4$ con ajuste de fase por longitud en el litoral asturiano).
* **Constituyentes de referencia:** Basados en constituyentes armónicos científicos abiertos de dominio público / [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (IHO / FES2014, LEGOS/CNES) calibrados para la referencia de Gijón.
* **Alcance:** Estimación estrictamente astronómica sobre cero hidrográfico, sin corrección meteorológica (presión atmosférica, viento ni oleaje) y con fines exclusivamente orientativos.

## Aviso de Uso
Tanto la cartografía geológica a escala 1:250.000, la capa de rugosidad intermareal derivada del MDT05 (5 m) como la estimación astronómica offline de marea tienen carácter exclusivamente orientativo para pesca recreativa desde costa y no son válidas para navegación marítima.
