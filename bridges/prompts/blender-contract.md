# The Blender script contract

A 3D asset in the Software Factory is one Python script for Blender, called `build.py`. Several authors each write one, so every script must behave the same way from the outside.

## How the script is run

```
blender --background --python-exit-code 1 --python build.py -- --out <folder> --name <asset name>
```

- Read `--out` and `--name` from the arguments that come after `--` in `sys.argv`.
- The script runs with no display and no user. It must not open a window or wait for input.
- Use only what ships with Blender: `bpy`, `bmesh`, `mathutils` and the Python standard library. No downloads, no other files as input.

## What the script must do

1. Start from an empty scene. Delete the default cube, light and camera.
2. Build the asset with code: meshes, modifiers, materials. Apply the modifiers before the export.
3. Give every material a clear name and a Principled BSDF with sensible base colour, roughness and metallic values.
4. Put the origin at the centre of the base of the asset, with the asset standing on the plane z = 0. Use metres. Apply scale and rotation.
5. Keep the mesh clean: no loose vertices, no faces inside the volume, normals pointing out.
6. Export `<folder>/<asset name>.glb` with `bpy.ops.export_scene.gltf`, format `GLB`, only the asset's objects.
7. After the export, add a camera and lights that are not part of the asset, frame the whole asset in a three-quarter view and render `<folder>/preview.png` at 768 by 768 pixels. Use the Workbench or EEVEE engine so that the render is fast. If the render fails, print the error and continue: the `.glb` is the deliverable.
8. Print one line at the end: `ASSET_OK <triangle count>`.

Let any other error stop the script. A Python traceback is the right result for a broken script.

## Quality

Model the real shape of the thing. Proportions and silhouette matter more than small detail. Keep the triangle count reasonable for a game asset unless the brief says otherwise.
