# Données cartographiques et scientifiques

Les mentions de Piment ne modifient pas les droits des producteurs. Les transformations sont réalisées pour la maquette et n’impliquent aucune approbation. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.fr) permet de partager et adapter avec attribution, lien vers la licence et indication des modifications.

## Données intégrées

- **Parcelles** — © Gouvernement du Québec, La Financière agricole du Québec. [BDPPAD](https://www.donneesquebec.ca/recherche/dataset/1995c916-81e5-4eed-9142-c3763423dfc8), CC BY 4.0. Contours simplifiés, découpés en tuiles et compressés dans fields/. Le script historique vise le millésime 2025.
- **Domaines bioclimatiques** — © Gouvernement du Québec, ministère des Ressources naturelles et des Forêts. [Classification écologique du territoire québécois](https://www.donneesquebec.ca/recherche/dataset/systeme-hierarchique-de-classification-ecologique-du-territoire), CC BY 4.0. Domaines rastérisés dans atlas/.
- **Couverture du sol** — © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium. [WorldCover 2021 v200](https://esa-worldcover.org/en/data-access), CC BY 4.0. Résolution réduite et tuilage.
- **Chutes d’eau** — © [contributeurs OpenStreetMap](https://www.openstreetmap.org/copyright). La liste mappedFalls de src/world/scenery.js est une sélection de positions et de noms sous [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Les trois GPX de test portent leur propre attribution OpenStreetMap et ne sont pas publiés avec le site.
- **Soleil** — éphémérides de [NASA/JPL Horizons](https://ssd.jpl.nasa.gov/horizons/), tables locales dans ephemeris.js utilisées pour calculer la position solaire.

## Relief

[Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), format Terrarium sur AWS. Tuiles québécoises encodées dans relief-quebec-v1.js et relief simplifié pour le rendu. [Sources et conditions Tilezen](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) selon la région.

- Canada — contient de l’information visée par la [Licence du gouvernement ouvert – Canada](https://ouvert.canada.ca/fr/licence-du-gouvernement-ouvert-canada).
- Europe — EU-DEM, données et informations Copernicus financées par l’Union européenne. Autriche © offene Daten Österreichs, DGM Österreich. Norvège © Kartverket. Royaume-Uni © Environment Agency, droits d’auteur et droits sur les bases 2015, tous droits réservés.
- États-Unis et monde — US Geological Survey (3DEP/NED, GMTED2010 et SRTM), NOAA (ETOPO1). Mexique — INEGI, relief continental 2016.
- Arctique — ArcticDEM produit avec des images DigitalGlobe, Inc., financé par la NSF (1043681, 1559691, 1542736).
- Australie © Commonwealth of Australia, Geoscience Australia 2017. Nouvelle-Zélande © Crown 2011, Land Information New Zealand et gouvernement néo-zélandais, tous droits réservés.

## Services de la carte enrichie

- [OpenFreeMap](https://openfreemap.org/) © [OpenMapTiles](https://openmaptiles.org/) © [contributeurs OpenStreetMap](https://www.openstreetmap.org/copyright), ODbL. Routes, bâtiments et hydrographie stylisés. Valhalla pour le recalage, Overpass pour les requêtes OSM et [Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing) pour les ouvrages.
- [CCE, NALCMS 2020](https://www.cec.org/north-american-environmental-atlas/land-cover-30m-2020/), classification adaptée depuis le service ArcGIS. Vérifier les conditions de la couche utilisée avant d’en redistribuer une copie.
- [HydroRIVERS](https://www.hydrosheds.org/products/hydrorivers), Lehner et Grill (2013), conditions HydroSHEDS. [HydroLAKES](https://www.hydrosheds.org/products/hydrolakes), Messager et al. (2016), CC BY 4.0. Sélection et simplification des cours d’eau et lacs via ArcGIS. Les réponses de test restent locales.
- Inventaire annuel des cultures 2024 © Agriculture et Agroalimentaire Canada, Licence du gouvernement ouvert – Canada. [USDA NASS Cropland Data Layer](https://www.nass.usda.gov/Research_and_Science/Cropland/) 2024. Classes regroupées pour le dessin des cultures.
