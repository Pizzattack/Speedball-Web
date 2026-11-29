# Composants tiers
- **PixiJS 7.4.2** (`pixi.min.js`) — licence MIT, voir `LICENSE-pixi.txt`. https://pixijs.com
- **Aucune donnée de jeu** n'est incluse dans ce dépôt (ni image disquette ADF, ni graphismes, ni sons, ni jaquette).
- La jaquette affichée sur l'écran d'accueil n'est **pas** dans le dépôt : chaque navigateur la télécharge au premier lancement depuis Wikimedia, puis en garde une copie locale. Ce visuel appartient à ses ayants droit (il n'est présenté sur Wikipédia que sous un régime d'usage loyal). Tu peux le remplacer par ta propre image (bouton « Ma jaquette… ») ou retirer ce téléchargement dans `main.js` (constante `COVER_URLS`).
