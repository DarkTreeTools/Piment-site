# Contrôle des nuages avant un changement du terrain

La référence est Piment v0.40 (`88d2124`). Comparer la référence et la branche sur la même machine, avec le même navigateur, le même moteur WebGL et la même taille de fenêtre. La comparaison utilise tous les octets RGBA du canevas Three.js. Les éléments HTML du panneau restent hors du canevas.

## Préparation

1. Servir deux copies locales du site sur des ports distincts. Dans la copie de référence, utiliser les sources et l’index de la v0.40 et rendre aussi disponible le fichier de test `tests/clouds.browser.js` de la branche. Les bibliothèques et les données doivent correspondre à la v0.40.
2. Utiliser un profil de navigateur jetable et vierge par version. Le test simule les requêtes externes de terrain et de rivière. Ces tuiles peuvent être mises en cache. Ne pas exécuter le test dans un profil de jeu.
3. Dans Chrome, émuler une fenêtre de 900 × 620 pixels, un rapport de pixels de 1 et `prefers-reduced-motion: reduce` avant de charger `/index.html?test`. Garder la page au premier plan. Le test active ensuite le vent à des instants fixes.

## Exécution

Exécuter une seule fois par chargement dans la console Chrome. La commande copie le résultat JSON.

```js
const { cloudRegression } = await import('./tests/clouds.browser.js')
copy(JSON.stringify(await cloudRegression()))
```

Enregistrer les deux résultats dans des fichiers séparés, puis lancer la comparaison depuis la racine du projet.

```sh
node tests/compare-clouds.mjs reference.json candidate.json
```

Vérifier aussi la console pour les erreurs de compilation des shaders. Une différence de pixels demande une inspection avant de changer la référence. La scène couvre un relief Terrarium synthétique, un cours d’eau vectoriel et une chute détectée sur les données brutes. Elle ne mesure ni les FPS ni la compatibilité de tous les pilotes GPU.

## Contrat du futur maillage

Conserver `land.source.sample(x, z)` en coordonnées de scène, indépendant du niveau de détail visible et de la caméra. Le calcul du relief des nuages utilise cette surface. L’exagération verticale s’applique une seule fois via `land.scene.scale.y`. Garder les tuiles d’altitude brutes jusqu’à la fin de la détection des chutes. Ne pas changer l’identité de la scène à chaque subdivision de tuile, car elle sert de clé de cache au relief des nuages.
