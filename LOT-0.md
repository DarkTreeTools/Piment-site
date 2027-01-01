# Piment · Lot 0 — référence avant le quadtree

Cette branche instrumente le rendu v0.40 restauré dans `668dfe0`. Le badge identifie la base. La présence du panneau « Piment / Lot 0 » distingue cette version de travail. Le maillage reste celui de la v0.40.

Servir le dépôt via HTTP local, par exemple avec `python -m http.server 8740 --bind 127.0.0.1`. Ouvrir http://127.0.0.1:8740/ et importer un GPX. Le site publié reste indépendant.

## Commandes

- **H** masque le panneau, suspend les mesures et remet en service les composants désactivés par le diagnostic. Appuyer à nouveau sur H pour retrouver les choix précédents. Le raccourci respecte la saisie dans les champs. La barre de titre permet de déplacer le panneau.
- **Continu** redessine la vue à chaque image du navigateur. Au repos, la v0.40 limite ses animations à environ 15 i/s, ou suspend son rendu. Une scène figée peut donc conserver la dernière mesure. Le mode continu ne force pas le recalcul des passes en cache.
- Les cases permettent de couper les ombres portées, le GTAO, les nuages, l’eau du terrain et les plantes. Décocher l’eau révèle les ouvertures de la géométrie d’origine. Les ombres de contact précalculées restent intégrées. Le GTAO pilote aussi une profondeur utilisée pour les reflets. Les cases autorisent les effets existants, sous réserve du réglage de la scène.
- **Réinitialiser** réactive les composants, désactive le mode continu et vide le relevé. **Exporter CSV** enregistre les 3 600 dernières soumissions du parcours courant, y compris les changements de réglage. Aucune coordonnée GPS dans ce fichier.

## Lire les résultats

Les durées sont en millisecondes. Les i/s et le p95 portent sur les intervalles d’affichage récents, sur 120 images au maximum. Le CPU mesure la préparation et la soumission JavaScript du rendu, y compris son instrumentation. Le GPU est mesuré par requêtes WebGL2 asynchrones quand le pilote le permet. Une case vide indique une mesure absente, encore en attente ou invalidée. Ne pas additionner ces durées.

Les triangles par catégorie concernent la vue principale. La chaussée inclut les groupes de sol routiers, accotements, murs, tabliers et ponts. Le guide GPX reste indépendant. Les bâtiments, le ciel, les autres objets et les passes auxiliaires expliquent la différence avec le total. Le nombre d’appels inclut les passes WebGL effectuées pendant la soumission, dont les cascades rafraîchies. Le pas affiché décrit la grille détaillée avant découpes. Le temps du paysage inclut les attentes de la construction réussie, dont le maillage fait partie.

Mémoire estimée à partir des attributs et textures accessibles via la scène, partagés comptés une fois. Les cibles internes du moteur, les copies du pilote et le reste du tas JS ne sont pas tous inclus. Le compteur de samplers du programme du sol cumule les uniformes actifs des deux étages et affiche à côté la limite fragment, à vérifier par étage si des textures de sommets sont introduites.

## Protocole de référence

1. Fixer le GPX, l’éclairage, la taille de fenêtre et le relief. Noter navigateur, GPU, alimentation et résolution du tampon.
2. Activer Continu. Stabiliser dix secondes et comparer vue générale, gros plan de rivière et passage de pont. Conserver le même cadrage entre deux réglages.
3. Exporter la référence puis couper un seul composant à la fois. Ignorer la compilation du premier rendu et les lignes dont l’intervalle est vide. Comparer trois répétitions. Le CSV garde les colonnes de cadrage pour faciliter la comparaison.
4. Conserver aussi un relevé en mouvement. Les ombres et l’occlusion peuvent rester en cache à caméra fixe. Les mesures réalisées en rendu logiciel ne servent pas de référence matérielle.
