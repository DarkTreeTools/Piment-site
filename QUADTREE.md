# Quadtree unifié

Depuis la v0.403, le quadtree est actif par défaut. Importer un GPX avec ou sans `?terrain=unified`. Comparer avec `/?terrain=sdf` pour mesurer le changement de sélection, ou avec `/?terrain=legacy` pour retrouver le maillage complet. H commande les diagnostics.

## Éclairage au zoom

Le sol utilise les normales du maillage détaillé pour la lumière et l’occlusion ambiante. Les deux chemins de transition (CPU et GPU) interpolent les normales avec les hauteurs. Un éventail mixte reprend les normales des sommets du sol quand ils existent. Les points exclusivement aquatiques conservent la normale géométrique de l’éventail.

Les trois cascades d’ombres couvrent des largeurs fixes de 0,7, √21 et 30 unités de scène. Leur centre suit le point visé par pas entiers de texels. Un changement de zoom seul ne modifie plus la taille des texels. En vue large, la zone de précision maximale reste centrée sur le point visé.

## Principe

- À l’import, les découpes d’origine restent disponibles pour le pointage, les contacts et les vues rapprochées. Une racine couvre toute l’emprise. Les feuilles regroupent 4 × 4 cellules de référence, à pas variable selon le parcours.
- La même sélection par erreur projetée décide pour le sol, les routes et les cours d’eau. Les nœuds de 4, 8 et 16 cellules de côté peuvent remplacer leurs descendants. Les lots de 128 cellules regroupent les commandes graphiques, sans choisir le niveau de détail.
- Une tuile mixte éloignée utilise un seul éventail. Les deux passes opaques terre et eau partagent les mêmes positions et les mêmes indices. Le champ de distance et la couverture déterminent les contours. Les points du périmètre restent présents pour raccorder les voisins. Les ponts restent indépendants. Les murs, les zones incomplètes et les petits éléments non représentables peuvent imposer du détail.
- Le morphing temporel reste actif dans les sous-arbres de sol uniforme. Les nœuds mixtes changent de support par seuil avec hystérésis. Les économies de triangles SDF sont déjà comprises dans le total du quadtree unifié. Les valeurs globales incluent les lots hors champ. Comparer aussi les triangles effectivement soumis à la caméra principale.

## Zoom intermédiaire depuis la v0.411

La caméra utilise la taille projetée d’une cellule au point visé pour quitter la vue d’ensemble. Quand la vue devient rasante, le premier plan reprend progressivement la priorité. L’entrée et la sortie ont des seuils distincts. La végétation change de modèle en quatre groupes. Les bâtiments conservent leurs modèles et seules les instances hors champ sont retirées de la vue principale.

Les tuiles de 16 × 16 cellules qui contiennent beaucoup de découpes peuvent utiliser une grille intermédiaire. Les bords reprennent les segments de la géométrie détaillée et le diagnostic les présente sous forme de quatre quadrants de 8 × 8. Une tuile partielle, un raccord incomplet ou une grille plus coûteuse que la géométrie d’origine conserve les triangles détaillés. Le terrain et l’eau partagent les indices de cette grille. Le champ de distance dessine les routes et les berges jusqu’au rétablissement des découpes locales.

La taille projetée de la chaussée et la part d’eau dans les cellules traversées par une rivière influencent l’ordre de raffinement. Le sélecteur répartit les changements sur plusieurs images avec un budget indicatif de 72 000 faces d’origine par image. Une première tuile plus lourde peut toujours passer. Ce budget ne limite ni le total de la scène ni le coût des ombres.

Le moteur conserve les objets hors champ dans les passes d’ombre. Pour un changement local de grille, il teste les volumes des cascades contre la zone modifiée. Un changement global ou une interpolation continue exige une mise à jour complète. Les sondes verticales de caméra utilisent l’index spatial de pointage déjà construit pour l’eau.

## Eau

La troisième couche de la texture de masques contient deux cartes statiques interpolées depuis les triangles d’eau. Elles décrivent la distance à la berge, la teinte, les hauts-fonds, la classe et le substrat. Elles ne stockent pas les sédiments mobiles. Le programme distant reprend les uniformes du matériau d’origine, notamment la texture dynamique de courant, de teinte et de concentration, les rapides, les vagues et le masque de réflexion HDR. La simulation des affluents reste dépendante des données hydrographiques vérifiées disponibles sur le parcours.

## Vérification

Exécuter `node --test tests/*.test.mjs`. Le test de confluence injecte des pigments dans un affluent synthétique et contrôle leur propagation en aval. Pour le test [WebGL](tests/NUAGES.md), utiliser `/index.html?test&terrain=unified` sur la branche. Le test isole le rendu distant pour mesurer sa réaction au changement de concentration. Les textures de nuages et d’ombres sont comparées avec la référence.

Le mode reste expérimental. Il conserve les coûts du maillage initial et ajoute des données de sélection et de texture. La teinte du fond est rééchantillonnée et quantifiée, avec une résolution finie. Vérifier les confluences et les changements de niveau sur des parcours réels et mesurer la mémoire et les temps d’image avant une mise en production.
