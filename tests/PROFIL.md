# Mesures locales du rendu unifié

Exécuter depuis la racine de Piment-site, avec Node 24, Chrome et Playwright accessible à Node. Garder le GPX et le répertoire de résultats existant hors du dépôt. Les tests de parcours interceptent les ressources du site localement et bloquent les demandes externes.

```sh
git worktree add --detach ../v040 88d2124
node tests/run-clouds.cjs ../v040 ../resultats
node tests/profile.cjs "../parcours.gpx" ../resultats/Trace
node tests/profile-stats.mjs ../resultats/Trace
```

Le contrôle des nuages compare successivement le mode classique et le mode unifié à la v0.40 sur une scène synthétique. Chaque exécution utilise un profil vierge.

Le banc de parcours utilise la forme GPX directement, sans recalage. Vérifier les champs bundled (relief embarqué), estimated (relief estimé) et ink (champ de sédiments). Les poses sont spécifiques au GPX et au format du canevas. La cible part du quart de la liste de points du modèle, puis revient au centre entre 8× et 0,5×.

Le serveur virtuel expose limitZoom et neutralise les demandes de dessin concurrentes dans viewer.js pendant le rejeu. Seule l’horloge des secteurs avance par pas fixes de 33,33 ms. Les animations ambiantes et les chronomètres restent en temps réel. Les fichiers de production restent intacts. Le mode Continu du panneau H est actif, avec un dessin par requestAnimationFrame. La cadence inclut la synchronisation du navigateur. Elle ne mesure pas la capacité maximale sans limite de rafraîchissement.

Après 35 images de stabilisation, le premier dézoom préchauffe les programmes et relève certains appels WebGL lents. Les quatre suivants sont mesurés sans ces sondes. Chaque dézoom compte 120 images, suivies de 30 images de retour exclues. Le JSON mesure du début de draw au prochain rappel du navigateur. La colonne interval du CSV concerne l’image précédente. CPU inclut les attentes de soumission. GPU provient des requêtes asynchrones du panneau. Les percentiles utilisent le rang supérieur. Les octets de géométrie et texture sont les estimations partielles du panneau.

Les sept captures et le relevé des instances sont pris sur un passage séparé. Les sphères englobantes des végétaux sont testées contre le champ de la caméra principale, sans occlusion. Les résultats comptent les soumissions par modèle, hors ombres. Le vent et l’eau animés ne permettent pas de comparer ces captures pixel par pixel sans synchronisation supplémentaire.
