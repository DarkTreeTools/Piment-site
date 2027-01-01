# Essai SDF · routes et rivières

Charger `/?terrain=sdf` et importer un GPX. Pour comparer, charger le même parcours avec `/?terrain=morph` dans une autre fenêtre aux dimensions identiques. Le mode SDF ajoute les empreintes distantes au quadtree avec transitions. Le mode par défaut reste inchangé.

## Mesures

Le panneau H et son CSV indiquent combien de cellules de chaussée et de rive sont passées au SDF. Une cellule mixte peut compter dans les deux colonnes. Le bilan des triangles SDF est calculé une seule fois par cellule sur les régions passées au SDF, y compris hors champ. Il déduit les deux passes des rives. Le bilan du quadtree porte sur le sol sec dans les secteurs visibles. Comparer les compteurs de la vue principale, les appels de dessin, le temps GPU et le p95 pour juger du coût réel.

## Rendu

1. Conserver les faces originales pour le pointage, le relief de référence et le rendu proche. Classer les triangles définitifs par cellule. Les tabliers sont des objets distincts. Écarter les cellules incomplètes, les murs, les désaccords des hauteurs de bord et les fortes ruptures. Conserver également les cellules où une seule des deux surfaces touche les coins malgré la présence simultanée de terre et d’eau.
2. Construire dans un worker un atlas RGBA sur deux couches. La première contient quatre distances signées approximatives, négatives à l’intérieur. La seconde contient la couverture issue de quatre sous-échantillons par texel. Les canaux représentent l’eau, l’enveloppe de l’accotement, le bord peint et l’asphalte. La résolution maximale est de 2 048 texels sur le grand axe, soit au plus 32 Mio pour les deux couches avant les mipmaps.
3. À distance, remplacer les découpes sélectionnées par un éventail qui conserve les sommets périphériques. Dans les cellules mixtes, les passes terre et eau utilisent les mêmes positions et indices, avec des tests de couverture complémentaires. Le matériau de l’eau conserve le traitement des vagues et le signal alpha HDR. Le programme simplifié du sol utilise une seule unité de texture pour les deux couches. Le programme du sol détaillé reste intact.
4. Choisir le rendu par région selon la taille projetée des cellules et le relief. Entrer sous 1,1 pixel par cellule et 0,36 pixel de relief projeté. Revenir au détail à 1,45 pixel ou 0,48 pixel de relief. Le changement se fait par seuil avec hystérésis. Le morphing temporel concerne le sol sec.

## Limites à surveiller

Le champ provient des triangles découpés par Piment. Le coût initial et la mémoire de la géométrie de référence subsistent. L’atlas est global et sa résolution reste finie. Le rendu distant du sol simplifie la matière et les contacts. Une variation d’éclairage ou de couleur reste possible au seuil, notamment en vue rasante. Le remplacement de certaines rives coûte deux passes. Mesurer avant tout déploiement par défaut.

## Régression

Exécuter `node --test tests/*.test.mjs`, puis [le test WebGL](tests/NUAGES.md) avec `/index.html?test&terrain=sdf` sur la branche. Contrôler la réduction des compteurs au rapprochement, la continuité sous les ponts, les îlots, la finesse des cours d’eau, les marquages des épingles et les reflets. Le test automatisé compare les textures de nuages et d’ombres à la v0.40. Une égalité des textures ne garantit pas l’identité de tous les pixels du terrain.
