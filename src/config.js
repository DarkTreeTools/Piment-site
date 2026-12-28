/** Longueurs en unités de maquette, sauf indication contraire. */
export const world = {
  span: 14, // Plus grande dimension du parcours.
  maxExaggeration: 12, // Amplification maximale du relief GPX.
  maxHeight: 2.7, // Limite verticale pour les grands dénivelés.
  base: 0.44, // Niveau de référence du profil non drapé.
  clearance: 0.11, // Décalage de la trace pour éviter le scintillement.
}

export const roads = {
  halfWidthM: (7 * 4) / 2, // Chaussée de référence de 7 m représentée à 4×.
  shoulderRatio: 0.39, // Part de l’écart réservée à chaque chaussée voisine.
  bendMargin: 0.34, // Fraction du rayon réservée en courbe serrée.
}

// Rapports sans unité, sauf le seuil de superficie des carrières en hectares.
export const vegetation = {
  scale: 0.8,
  density: 1.2,
  vegetationScale: 0.8,
  vegetationDensity: 1.2,
  quarryMinHa: 100,
  cityDensity: 1.56,
  densityBoost: 0.85,
}

// Résolutions des cartes d’ombres en pixels, de la plus proche à la plus éloignée.
export const shadows = { cascades: [1024, 1024, 2048], single: [2048] }

// Délais en millisecondes par tentative et nombres de tâches simultanées.
export const network = {
  mapMs: 20000,
  cropMs: 12000,
  bridgesMs: 4500,
  localMs: 1200,
  matchMs: 35000,
  repairMs: 12000,
  terrainWorkers: 6,
  tileWorkers: 5,
  retryMs: 350,
}

// Points d’accès remplaçables. Conserver les barres finales des préfixes.
export const services = {
  valLocal: { label: 'Valhalla local', url: 'http://127.0.0.1:8002' },
  valDemo: { label: 'Valhalla public', url: 'https://valhalla1.openstreetmap.de' },
  osm: { label: 'OpenFreeMap', url: 'https://tiles.openfreemap.org/' },
  terrain: { label: 'Mapzen', url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' },
  cover: {
    label: 'NALCMS',
    url: 'https://tiledimageservices7.arcgis.com/oF9CDB4lUYF7Um9q/arcgis/rest/services/NA_NALCMS_landcover_2020v2_30m/ImageServer',
  },
  rivers: {
    label: 'HydroRIVERS',
    url: 'https://services1.arcgis.com/V0HKtaD602PKtWJz/arcgis/rest/services/HydroRIVERS_NA/FeatureServer/29',
  },
  lakes: {
    label: 'HydroLAKES',
    url: 'https://services5.arcgis.com/caWDr9qv9f34KIAZ/arcgis/rest/services/HydroLAKES_Polygons/FeatureServer/0',
  },
  usda: { label: 'USDA', url: 'https://pdi.scinet.usda.gov/image/rest/services/CDL_WM/ImageServer' },
  aac: {
    label: 'AAC',
    url: 'https://www.agr.gc.ca/imagery-images/rest/services/annual_crop_inventory/2024/ImageServer',
  },
  overpass: { label: 'Overpass', url: 'https://overpass-api.de/api/interpreter?data=' },
  wikidata: {
    label: 'Wikidata',
    url: 'https://www.wikidata.org/w/api.php?action=wbgetentities&props=claims&format=json&origin=*&ids=',
  },
}
