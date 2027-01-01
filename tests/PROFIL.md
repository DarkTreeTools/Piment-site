# Mesures locales du rendu unifié

Exécuter depuis la racine de Piment-site, avec Node 24, Chrome et Playwright accessible à Node. Garder le GPX et le répertoire de résultats existant hors du dépôt. Les tests de parcours interceptent les ressources du site localement et bloquent les demandes externes.

```sh
git worktree add --detach ../v040 88d2124
node tests/run-clouds.cjs ../v040 ../resultats
node tests/profile.cjs "../parcours.gpx" ../resultats/Trace
node tests/profile-stats.mjs ../resultats/Trace
```

Le contrôle des nuages compare successivement le mode classique et le mode unifié à la v0.40 sur une scène synthétique. Chaque exécution utilise un profil vierge.

## Avant une publication

En plus du contrôle des nuages, rejouer les parcours de référence avec leurs tuiles réelles. Utiliser un dossier de sortie distinct par parcours.

```sh
node --test tests/*.test.mjs
node tests/reference-route.cjs ../v040 "../parcours.gpx" ../tiles ../resultats/Import
```

Le cache contient les réponses brutes d’OpenFreeMap et de Mapzen, y compris le catalogue OpenFreeMap. Chaque fichier porte le SHA-256 hexadécimal de son URL complète. Le test fonctionne hors ligne et signale toute tuile absente. Il ouvre le GPX via le sélecteur de fichiers et laisse le moteur construire lui-même le réseau routier. Il bloque le recalage et les sources complémentaires. Garder le GPX, les tuiles et les captures hors du dépôt.

Choisir un trajet avec des routes, des rivières et du sol visible près du départ. Vérifier les compteurs de géométrie, les modèles instanciés, la couverture nuageuse, les caméras et le retour au niveau proche après dézoom. Comparer aussi visuellement les PNG de référence et de la version candidate aux mêmes positions. Vérifier la continuité des berges, les ponts et chaussées, les nuages et les ombres. Le mode maillage colore en jaune la subdivision des cellules régulières. Les découpes fines des routes et des berges restent à leur résolution propre.

## Profilage des performances

Le banc de parcours utilise la forme GPX directement, sans recalage. Vérifier les champs bundled (relief embarqué), estimated (relief estimé) et ink (champ de sédiments). Les poses sont spécifiques au GPX et au format du canevas. La cible part du quart de la liste de points du modèle, puis revient au centre entre 8× et 0,5×.

Le serveur virtuel expose limitZoom et neutralise les demandes de dessin concurrentes dans viewer.js pendant le rejeu. Seule l’horloge des secteurs avance par pas fixes de 33,33 ms. Les animations ambiantes et les chronomètres restent en temps réel. Les fichiers de production restent intacts. Le mode Continu du panneau H est actif, avec un dessin par requestAnimationFrame. La cadence inclut la synchronisation du navigateur. Elle ne mesure pas la capacité maximale sans limite de rafraîchissement.

Après 35 images de stabilisation, le premier dézoom préchauffe les programmes et relève certains appels WebGL lents. Les quatre suivants sont mesurés sans ces sondes. Chaque dézoom compte 120 images, suivies de 30 images de retour exclues. Le JSON mesure du début de draw au prochain rappel du navigateur. La colonne interval du CSV concerne l’image précédente. CPU inclut les attentes de soumission. GPU provient des requêtes asynchrones du panneau. Les percentiles utilisent le rang supérieur. Les octets de géométrie et texture sont les estimations partielles du panneau.

Les sept captures et le relevé des instances sont pris sur un passage séparé. Les sphères englobantes des végétaux sont testées contre le champ de la caméra principale, sans occlusion. Les résultats comptent les soumissions par modèle, hors ombres. Le vent et l’eau animés ne permettent pas de comparer ces captures pixel par pixel sans synchronisation supplémentaire.

## Traces de 1 000 km

Ces commandes testent le sélecteur de fichier avec des GPX synthétiques de 1 000 km. Aucun fichier personnel ni accès aux services distants n’est nécessaire. Les arguments indiquent le nombre d’intervalles, le nombre d’imports consécutifs dans la même page, puis le scénario. La trace contient un point de plus que le nombre d’intervalles.

```sh
node tests/long-route.cjs 100000 2 fallback
node tests/long-route.cjs 100000 2 dem
node tests/long-route.cjs 100000 2 missing
node tests/long-route.cjs 184000 12 fallback
```

- `fallback` bloque les tuiles pour contrôler le relief estimé.
- `dem` fournit des tuiles PNG Terrarium synthétiques. Le navigateur décode et assemble les altitudes.
- `missing` retire la première tuile, puis permet sa lecture au prochain import. Le test vérifie le passage du relief estimé au relief simulé.

Chaque ligne JSON indique la taille du GPX, la durée jusqu’à la disponibilité des commandes, le pas de grille en mètres, le nombre de géométries et de textures comptées par Three.js et la mémoire JavaScript après collecte. Les requêtes de tuiles sont cumulées. Les nombres de géométries et de textures ne mesurent pas les octets en mémoire vidéo. Les tests vérifient le kilométrage, le profil, le quadtree et les erreurs WebGL. Ils ne mesurent ni le débit des services ni la qualité d’un recalage routier réel.

Pour tester le rétablissement du contexte WebGL après une perte simulée, utiliser `node tests/long-route.cjs 10000 2 fallback --restore`. Le test provoque trois pertes par import dans une page isolée. Il compare les pixels à caméra fixe et vérifie que les cartes d’ombre ont été recréées avant le dessin manuel. Le deuxième import contrôle aussi la libération des ressources du premier.
