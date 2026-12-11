# Virtual Museum

## Run it

Browsers block the JSON, images and models when you open index.html directly. Serve the folder instead:

    npx serve .
    # or
    python -m http.server 8000

Then open the address it prints.

## Folders

- `art/`: paintings, photos, videos (.mp4 or .webm)
- `models/`: .glb files, including `male.glb`, `female.glb` and any 3D objects
- `data/rooms.json`: defines every room. Most content changes happen here.
- `js/` and `css/`: the code. You shouldn't need to edit these to add content.

## rooms.json

Each room has a unique `id`. `size` is the full width and depth in metres, `height` is the ceiling height. `theme` sets wall, floor and light colours, the ambient light level and the spotlight strength.

Art entries in `art`:
- `type`: `"image"` or `"video"`
- `src`: path under `art/`
- `title`: shown in the viewer
- `x`, `y`, `z`: position in metres. `y` is the centre height, 1.8 is eye level.
- `ry`: rotation so the piece faces into the room. A north wall (z = -half) uses 0, the south wall uses 3.1416, the east wall uses -1.5708 and the west wall uses 1.5708.
- `w`: width in metres. Height follows the image's or video's proportions.

Objects in `objects` (3D models):
- `model`: path to the .glb
- `preview`: image shown when a visitor taps the object
- `title`, `x`, `z`, `height` (metres)

Doors in `doors`:
- `x`, `z`: position. Put it on a wall, so either `x` or `z` is close to plus or minus half the room size.
- `to`: id of the room it leads to
- `label`: text on the sign above the doorway
- `spawn`: where the visitor appears in the target room. `yaw` sets the facing direction (0 faces -z, 3.1416 faces +z).
- `radius` (optional, default 1): how close the visitor must walk to trigger it

## Characters

The customizer expects meshes named `Hair_*` and `Outfit_*` inside `male.glb` and `female.glb`. Only the piece matching the chosen hair or outfit name is shown.
