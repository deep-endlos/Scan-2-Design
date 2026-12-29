"""Headless Cycles still. Run in an isolated directory with a trusted S2D export."""
import json
import math
import os
import resource
import struct
import time
from pathlib import Path

import bpy  # registers the blf and imbuf modules
import blf
import imbuf
import numpy as np
from mathutils import Matrix, Vector

start = time.monotonic()
SKY_STRENGTH = 4
SUN_THRESHOLD = 10  # HDRI radiance above this belongs to the solar disc
SUN_SCALE = .1
LIGHT_SATURATION = .55
FILL_STRENGTH = .2
FILL_DROP = .02  # metres below the ceiling
TARGET_LIGHT = 1.15  # exposed median light on visible surfaces
BACKDROP = 2  # exposed sky strength
cfg = json.loads(Path("settings.json").read_text())
if cfg["schemaVersion"] != 1:
    raise ValueError("Unsupported render settings")
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
bpy.ops.import_scene.gltf(filepath=str(Path("scene.glb").resolve()), merge_vertices=False)


def translate(mat, role, finish):
    mat.use_nodes = True
    tree = mat.node_tree
    node = tree.nodes.new
    link = tree.links.new
    bsdf = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    inputs = bsdf.inputs
    if role == "glass":
        # Thin pane. Let direct daylight through without requiring caustics.
        inputs["Alpha"].default_value = 1
        # A single plane has no exit interface. Use Fresnel reflection with
        # straight-through visibility so the garden stays in perspective.
        inputs["Metallic"].default_value = 1
        inputs["Roughness"].default_value = .03
        inputs["Base Color"].default_value = (.97, .99, 1, 1)
        mix = node("ShaderNodeMixShader")
        reflection = node("ShaderNodeMath")
        reflection.operation = "MULTIPLY"
        link(node("ShaderNodeFresnel").outputs[0], reflection.inputs[0])
        light = node("ShaderNodeLightPath")
        unshadowed = node("ShaderNodeMath")
        unshadowed.operation = "SUBTRACT"
        unshadowed.inputs[0].default_value = 1
        link(light.outputs["Is Shadow Ray"], unshadowed.inputs[1])
        link(unshadowed.outputs[0], reflection.inputs[1])
        link(reflection.outputs[0], mix.inputs[0])
        link(node("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
        link(bsdf.outputs[0], mix.inputs[2])
        link(mix.outputs[0], next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL").inputs[0])
    elif cfg["preset"] == "clay":
        inputs["Base Color"].default_value = (.67, .65, .61, 1)
        inputs["Roughness"].default_value = .88
    elif finish >= 0:
        if role == "floor":
            # A thin satin finish catches grazing window reflections while
            # the base still uses the original roughness and normal maps.
            inputs["Coat Weight"].default_value = .23
            inputs["Coat Roughness"].default_value = .28
        elif role in ("wall", "column"):
            # Columns in a junction continue the wall paint around them.
            inputs["Sheen Weight"].default_value = .08
            inputs["Sheen Roughness"].default_value = .65
        for key, socket in (("color", "Base Color"), ("normalGL", "Normal"), ("roughness", "Roughness")):
            path = Path(f"{finish}-{key}.jpg")
            if not path.exists():
                continue
            tex = node("ShaderNodeTexImage")
            tex.image = bpy.data.images.load(str(path.resolve()))
            tex.image.colorspace_settings.name = "sRGB" if key == "color" else "Non-Color"
            out = tex.outputs[0]
            if key == "normalGL":
                normal = node("ShaderNodeNormalMap")
                link(out, normal.inputs["Color"])
                out = normal.outputs[0]
                if role == "floor":
                    link(out, inputs["Coat Normal"])
            link(out, inputs[socket])
    elif role in ("wall", "ceiling"):
        # Keep the linear base colour exported by Studio.
        noise = node("ShaderNodeTexNoise")
        link(node("ShaderNodeTexCoord").outputs["Object"], noise.inputs["Vector"])
        noise.inputs["Scale"].default_value = 95 if role == "ceiling" else 220
        noise.inputs["Detail"].default_value = 3
        bump = node("ShaderNodeBump")
        bump.inputs["Distance"].default_value = .00032 if role == "ceiling" else .00012
        link(noise.outputs[0], bump.inputs["Height"])
        link(bump.outputs[0], inputs["Normal"])

    if role in ("skirting", "door", "window", "opening"):
        bevel = node("ShaderNodeBevel")
        bevel.inputs["Radius"].default_value = .0015
        bevel.samples = 3
        link(bevel.outputs["Normal"], inputs["Normal"])

    if role == "wall":
        # Walk cameras can clip the near face. Babylon culls the reverse
        # face. Keep it opaque to indirect, reflection and shadow rays.
        hidden = node("ShaderNodeMath")
        hidden.operation = "MULTIPLY"
        link(node("ShaderNodeNewGeometry").outputs["Backfacing"], hidden.inputs[0])
        link(node("ShaderNodeLightPath").outputs["Is Camera Ray"], hidden.inputs[1])
        mix = node("ShaderNodeMixShader")
        link(hidden.outputs[0], mix.inputs[0])
        link(bsdf.outputs[0], mix.inputs[1])
        link(node("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[2])
        link(mix.outputs[0], next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL").inputs[0])


seen = set()
bounds = []
for obj in scene.objects:
    if obj.type != "MESH":
        continue
    role = obj["role"]
    if not obj.get("meshId") or not obj.get("id"):
        raise ValueError("Missing architectural identity")
    bounds.extend(obj.matrix_world @ Vector(p) for p in obj.bound_box)
    if obj["kind"] in ("floor", "ceiling"):
        sign = 1 if role == "floor" else -1
        if any((obj.matrix_world.to_3x3() @ p.normal).z * sign < .99 for p in obj.data.polygons if p.area > 1e-9):
            raise ValueError(f"Incorrect winding: {obj.name}")
    mat = obj.active_material
    if mat not in seen:
        translate(mat, role, obj["finish"])
        seen.add(mat)


def core_materials(path):
    """Drop the retired specular-glossiness extension from a job's GLB copy.

    Blender prefers it to the core values, which the Studio viewer uses.
    """
    name = "KHR_materials_pbrSpecularGlossiness"
    data = path.read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + size])
    if name not in gltf.get("extensionsUsed", []):
        return
    for mat in gltf.get("materials", []):
        if "pbrMetallicRoughness" in mat:
            mat.get("extensions", {}).pop(name, None)
    body = json.dumps(gltf).encode()
    body += b" " * (-len(body) % 4)
    rest = data[20 + size:]
    path.write_bytes(struct.pack("<4sIIII", b"glTF", 2, 20 + len(body) + len(rest), len(body), 0x4E4F534A) + body + rest)


def add_furniture():
    """Stand each placed GLB on its floor, centred on its footprint."""
    path = Path("furniture.json")
    if not path.exists():
        return
    clay = None
    if cfg["preset"] == "clay":
        clay = bpy.data.materials.new("Furniture clay")
        clay.use_nodes = True
        inputs = next(n for n in clay.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
        inputs["Base Color"].default_value = (.67, .65, .61, 1)
        inputs["Roughness"].default_value = .88
    for item in json.loads(path.read_text()):
        model = Path(item["model"])
        core_materials(model)
        before = set(scene.objects)
        bpy.ops.import_scene.gltf(filepath=str(model.resolve()))
        added = [o for o in scene.objects if o not in before]
        for obj in [o for o in added if o.type in ("LIGHT", "CAMERA")]:
            added.remove(obj)
            bpy.data.objects.remove(obj)
        bpy.context.view_layer.update()
        meshes = [o for o in added if o.type == "MESH"]
        points = [o.matrix_world @ v.co for o in meshes for v in o.data.vertices]
        low, high = [Vector([f(p[i] for p in points) for i in range(3)]) for f in (min, max)]
        base = Vector(((low.x + high.x) / 2, (low.y + high.y) / 2, low.z))
        # The plan maps to Blender as (-x, -y), so its zero angle is a half turn.
        # A resized item stretches its model to the chosen size.
        size = item.get("size")
        grow = [size[key] / 1000 / max(high[i] - low[i], 1e-6)
                for i, key in enumerate(("widthMm", "depthMm", "heightMm"))] if size else (1, 1, 1)
        place = (Matrix.Translation(Vector((-item["x"], -item["y"], item["elevationMm"])) / 1000)
                 @ Matrix.Rotation(math.radians(item["rotationDeg"] + 180), 4, "Z")
                 @ Matrix.Diagonal((*grow, 1))
                 @ Matrix.Translation(-base))
        for obj in [o for o in added if o.parent not in added]:
            obj.matrix_world = place @ obj.matrix_world
        for obj in meshes:
            obj["kind"] = "furniture"
            if clay:
                obj.data.materials.clear()
                obj.data.materials.append(clay)


add_furniture()
print("World bounds (m)", [(min(a), max(a)) for a in zip(*bounds)], flush=True)


def world(v):
    # Babylon serializer reflects X, then glTF Y-up -> Blender Z-up.
    return Vector((-v[0], -v[2], v[1]))


cam = cfg["camera"]
bpy.ops.object.camera_add(location=world(cam["position"]))
camera = scene.camera = bpy.context.object
camera.rotation_euler = (world(cam["target"]) - camera.location).to_track_quat("-Z", "Y").to_euler()
camera.data.sensor_fit = "VERTICAL"
camera.data.lens = camera.data.sensor_height / (2 * math.tan(cam["verticalFov"] / 2))
camera.data.clip_start = .025  # Studio walk.minZ, metres
camera.data.clip_end = 2000

scene.world = bpy.data.worlds.new("Sky")
scene.world.use_nodes = True
tree = scene.world.node_tree
bg = tree.nodes.get("Background")
env = tree.nodes.new("ShaderNodeTexEnvironment")
env.image = bpy.data.images.load(str(Path(__file__).with_name("garden_nook_2k.hdr")))
# Rotate the entire sky together so shadows, reflections and the visible
# exterior agree. Keep the sun fixed in world space as the camera moves.
rotate = tree.nodes.new("ShaderNodeVectorRotate")
rotate.rotation_type = "Z_AXIS"
rotate.inputs["Angle"].default_value = math.radians(-75)
tree.links.new(tree.nodes.new("ShaderNodeTexCoord").outputs["Generated"], rotate.inputs["Vector"])
tree.links.new(rotate.outputs["Vector"], env.inputs["Vector"])


def math_node(operation, a, b, kind="ShaderNodeVectorMath"):
    n = tree.nodes.new(kind)
    n.operation = operation
    for socket, value in zip(n.inputs, (a, b)):
        if hasattr(value, "links"):
            tree.links.new(value, socket)
        else:
            socket.default_value = value
    return n.outputs[0]


# A few solar pixels hold over 80% of the light in this HDRI. Keep their
# direction and shadows, but soften them so patches retain floor detail.
sky = math_node("MINIMUM", env.outputs["Color"], (SUN_THRESHOLD,) * 3)
sun = math_node("MULTIPLY", math_node("SUBTRACT", env.outputs["Color"], sky), (SUN_SCALE,) * 3)
# Mostly neutral daylight keeps white paint and catalogue colours true.
neutral = tree.nodes.new("ShaderNodeHueSaturation")
neutral.inputs["Saturation"].default_value = LIGHT_SATURATION
tree.links.new(math_node("ADD", sky, sun), neutral.inputs["Color"])
tree.links.new(neutral.outputs["Color"], bg.inputs["Color"])
bg.inputs["Strength"].default_value = SKY_STRENGTH
# Show the original sky to the camera. Its strength follows the metered
# exposure below, so the view outside is never washed out or black.
backdrop = tree.nodes.new("ShaderNodeBackground")
tree.links.new(env.outputs["Color"], backdrop.inputs["Color"])
mix = tree.nodes.new("ShaderNodeMixShader")
tree.links.new(tree.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"], mix.inputs[0])
tree.links.new(bg.outputs[0], mix.inputs[1])
tree.links.new(backdrop.outputs[0], mix.inputs[2])
tree.links.new(mix.outputs[0], tree.nodes["World Output"].inputs["Surface"])


def add_fill(ceilings):
    """Give each ceilinged room soft light, including rooms without windows.

    The panels follow the room outline and hang just below its ceiling. They
    pass every ray through, and cameras and reflections never see them.
    """
    mat = bpy.data.materials.new("Fill")
    mat.use_nodes = True
    nodes, link = mat.node_tree.nodes, mat.node_tree.links.new
    nodes.clear()
    emission = nodes.new("ShaderNodeEmission")
    emission.inputs["Strength"].default_value = FILL_STRENGTH
    add = nodes.new("ShaderNodeAddShader")
    link(emission.outputs[0], add.inputs[0])
    link(nodes.new("ShaderNodeBsdfTransparent").outputs[0], add.inputs[1])
    link(add.outputs[0], nodes.new("ShaderNodeOutputMaterial").inputs["Surface"])
    for ceiling in ceilings:
        panel = ceiling.copy()
        panel.data = ceiling.data.copy()
        panel.data.materials.clear()
        panel.data.materials.append(mat)
        panel.matrix_world = Matrix.Translation((0, 0, -FILL_DROP)) @ ceiling.matrix_world
        panel.visible_camera = panel.visible_glossy = panel.visible_shadow = False
        scene.collection.objects.link(panel)


add_fill([o for o in scene.objects if o.type == "MESH" and o["kind"] == "ceiling"])
scene.render.engine = "CYCLES"
scene.cycles.device = os.getenv("CYCLES_DEVICE", "CPU")
scene.cycles.samples = 8 if cfg["quality"] == "draft" else 48
scene.cycles.use_denoising = True
scene.cycles.denoiser = "OPENIMAGEDENOISE"
scene.cycles.diffuse_bounces = 8
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"
scene.render.resolution_percentage = 100


def meter():
    """Return stops that bring the median light on visible surfaces to target.

    Diffuse light passes exclude surface colour, like an incident light meter.
    Charcoal or dark timber therefore stays dark rather than turning grey.
    """
    samples = scene.cycles.samples
    scene.cycles.samples = 16
    scene.render.resolution_x, scene.render.resolution_y = 160, 90
    layer = scene.view_layers[0]
    layer.use_pass_diffuse_direct = layer.use_pass_diffuse_indirect = layer.use_pass_diffuse_color = True
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    source = tree.nodes.new("CompositorNodeRLayers")
    output = tree.nodes.new("CompositorNodeOutputFile")
    output.base_path = str(Path("meter").resolve())
    output.format.file_format = "OPEN_EXR"
    output.format.color_depth = "32"
    output.file_slots.clear()
    names = ("DiffDir", "DiffInd", "DiffCol")
    for name in names:
        output.file_slots.new(name)
        tree.links.new(source.outputs[name], output.inputs[name])
    bpy.ops.render.render()
    scene.use_nodes = False
    layer.use_pass_diffuse_direct = layer.use_pass_diffuse_indirect = layer.use_pass_diffuse_color = False
    scene.cycles.samples = samples
    passes = [read_pixels(next(Path("meter").glob(name + "*.exr"))) for name in names]
    light = (passes[0] + passes[1]) @ np.array([.2126, .7152, .0722])
    lit = light[passes[2].max(axis=1) > .02]
    if lit.size < 100:
        return 0
    return float(np.clip(math.log2(TARGET_LIGHT / max(np.median(lit), 1e-6)), -3, 5))


def read_pixels(path):
    image = bpy.data.images.load(str(Path(path).resolve()), check_existing=False)
    pixels = np.empty(len(image.pixels), dtype=np.float32)
    image.pixels.foreach_get(pixels)
    bpy.data.images.remove(image)
    return pixels.reshape(-1, 4)[:, :3]


def watermark(path):
    """Draw NestLIKE in the lower right corner of the encoded PNG."""
    image = imbuf.load(path)
    width, height = image.size
    font = 0
    blf.size(font, height * .045)
    text_width, _ = blf.dimensions(font, "NestLIKE")
    margin = height * .04
    x, y = width - margin - text_width, margin
    offset = max(1, height / 500)
    with blf.bind_imbuf(font, image):
        # The soft dark edge keeps white lettering legible on pale walls.
        for dx, dy, shade, alpha in ((offset, -offset, 0, .35), (0, 0, 1, .72)):
            blf.position(font, x + dx, y + dy, 0)
            blf.color(font, shade, shade, shade, alpha)
            blf.draw_buffer(font, "NestLIKE")
    imbuf.write(image, filepath=path)
    image.free()


metered = meter()
print("Metered exposure (EV)", round(metered, 2), flush=True)
scene.view_settings.exposure = metered + cfg["exposure"]
backdrop.inputs["Strength"].default_value = BACKDROP / 2 ** metered
scene.render.resolution_x = cfg["output"]["width"]
scene.render.resolution_y = cfg["output"]["height"]
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = str(Path("image.png").resolve())
bpy.ops.render.render(write_still=True)
# Inspect the actual encoded PNG before the worker publishes it. Ignore alpha
# and tolerate AgX's black point and 8-bit dithering.
if not np.any(read_pixels(scene.render.filepath) > 8 / 255):
    raise ValueError("Black render. Move the camera away from walls or check daylight access.")
watermark(scene.render.filepath)
metrics = dict(seconds=round(time.monotonic()-start, 2),
               peakMiB=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024))
Path("metrics.json").write_text(json.dumps(metrics))
print(metrics, flush=True)
