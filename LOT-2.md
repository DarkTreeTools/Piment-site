# Lot 2 · Quadtree expérimental sur sol sec

Ouvrir `/?terrain=morph`, importer un GPX, puis utiliser H pour afficher ou masquer les mesures. Comparer à `/?terrain=lod` pour isoler le coût des transitions et à `/?terrain=legacy` pour revenir au terrain de référence. Sans paramètre, le rendu de référence reste actif. Aucun réglage des nuages ne dépend du mode.

## Transition progressive

Le mode `morph` superpose les triangles du parent à ceux des quatre enfants pour construire un découpage commun. Les intersections sont calculées une fois par taille de tuile. Un seul maillage temporaire regroupe les transitions actives, avec 180 ms par niveau et une progression réversible. La hauteur et la normale sont interpolées à coordonnées horizontales fixes. Les intervalles entre images sont plafonnés à 60 ms pour éviter de sauter une transition sur une image lente.

Zoomer vers une crête, inverser le zoom puis relâcher. Le compteur de transitions doit disparaître à caméra fixe, même avec le vent en pause. Le bilan des triangles inclut le maillage temporaire. Un zoom très rapide peut faire monter le coût CPU, la mémoire et le nombre de triangles pendant la transition. Mesurer les temps d’image sur machine réelle.

## Ce que mesure le panneau

- Les nœuds correspondent aux tuiles simplifiées des secteurs de sol dans le champ de la caméra.
- Les triangles évités sont la différence entre leurs indices complets et les indices sélectionnés, avant les passes de rendu. Ne pas multiplier cette économie par le nombre de passes pour en déduire des FPS.
- L’erreur est une estimation en pixels à partir du relief résiduel, de la profondeur, de l’exagération verticale et de la focale. Elle ne mesure pas les différences d’éclairage. Les seuils de sélection et de retour sont 0,32 et 0,48 pixel.

## Limites

La grille complète sert encore au pointage, aux contacts et aux nuages. Les nœuds de 16, 8 et 4 cellules réutilisent les sommets du secteur. Leurs bords complets sont conservés. Les zones découpées, les ruptures de matériau, la route, les berges et l’eau restent détaillées. La sélection change les indices sans changer les textures. Elle ajoute un coût CPU et mémoire au chargement. Le pas proche est celui du lot 1, variable selon le parcours. Les essais SDF et la génération locale à 2 m restent à faire.

## Vérifications

Pour la transition, utiliser `/index.html?test&terrain=morph`. Pendant le changement de relief, le test compare le volume et les ombres au rendu oblique de la v0.40, y compris quand le vent est en pause. La surface du terrain continue d’évoluer indépendamment du vent.

Exécuter `node --test tests/*.test.mjs` avec Node 24. Pour les nuages, suivre [la procédure WebGL](tests/NUAGES.md) en chargeant `/index.html?test&terrain=lod` sur la branche. Copier les mêmes tests sur la référence. Le comparateur vérifie la texture du volume et des ombres pour chaque vue active avant composition sur le terrain. Il vérifie séparément les réactions du rendu final aux commandes du vent, des ombres et du panneau. En mode de référence, il compare aussi tous les pixels du rendu final face à la v0.40.
