# Renders the loading-screen hero shot: the Jeep on the Magny-Cours grid.
# Usage: Blender -b --python game/assets/render_loading.py -- [res=1920] [samples=64] [shot=front|rear] [out=...]
import bpy, math, os, sys, re
from mathutils import Vector
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
P = dict(res="1920", samples="64", shot="front", out="game/assets/loading_front.png", exposure="0")
for a in argv: k, v = a.split("=", 1); P[k] = v
ROOT = os.path.abspath(".")
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene

# ---- track
bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "circuit-de-nevers-magny-cours-2019-layout/source/magny cours.glb"))
ALPHA_RE = re.compile(r"TREE|PINE|BUSH|GRASS_ROW|3DGRAS|CROWD|FENCE|GRDL|SAFETY|PLANT|FLAG|CREW|MARSHAL|CAMGUY|SCAFF|RAIL|TENTSTRAP|STANDFENCE|BRDGBAR|STARTING|TOWERMETAL|STRUCT|CRANE|TELEHANDLER|GATE|STRP_|DECAL|SHADOW")
for m in bpy.data.materials:
    if not m.use_nodes: continue
    nt = m.node_tree
    bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    tex = next((n for n in nt.nodes if n.type == 'TEX_IMAGE'), None)
    if not bsdf: continue
    name = m.name.upper()
    if tex and ALPHA_RE.search(name):
        nt.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    if re.search(r"GLASS|^WIND0", name):
        bsdf.inputs['Alpha'].default_value = 0.4

# ---- ground point under the grid slot (keep casting down until we hit the road surface)
grid_gl = (-6.19, 320.91); fwd_gl = (-0.5916, -0.8062)
x, y = grid_gl[0], -grid_gl[1]
dg = bpy.context.evaluated_depsgraph_get()
origin = Vector((x, y, 80)); ground = None
for _ in range(20):
    hit, loc, nrm, idx, obj, mat = sc.ray_cast(dg, origin, Vector((0, 0, -1)))
    if not hit: break
    slot = obj.data.polygons[idx].material_index if obj.type == 'MESH' else 0
    mname = obj.material_slots[slot].material.name if obj.material_slots else ''
    if re.match(r"ROAD|STRP|RMBL|DECAL", mname.upper()): ground = loc; break
    origin = loc - Vector((0, 0, 0.01))
if ground is None: ground = Vector((x, y, 8.0)); print("WARNING: ground not found")
print("GROUND", tuple(round(v, 3) for v in ground))

# ---- jeep
before = set(bpy.data.objects)
bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "jeep-wrangler-adventure-rubicon-wwwvecarzcom/source/jeep wrangler adventure rubicon001.glb"))
jeep_objs = [o for o in bpy.data.objects if o not in before]
rig = bpy.data.objects.new("JeepRig", None); sc.collection.objects.link(rig)
for o in jeep_objs:
    if o.parent is None: o.parent = rig
F = Vector((fwd_gl[0], -fwd_gl[1], 0)).normalized()       # gl forward (x,z) -> blender (x,-z)
rig.location = ground
rig.rotation_euler = (0, 0, math.atan2(F.y, F.x) - math.pi / 2)  # jeep forward is blender +Y

TEXDIR = os.path.join(ROOT, "jeep-wrangler-adventure-rubicon-wwwvecarzcom/textures")
def mat(name, color=(0.03, 0.03, 0.03), metal=0.0, rough=0.5, emit=None, emit_str=0.0, alpha=1.0, coat=0.0, image=None, wheel_mask=False):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; b = nt.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1); b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough; b.inputs['Alpha'].default_value = alpha
    if coat: b.inputs['Coat Weight'].default_value = coat; b.inputs['Coat Roughness'].default_value = 0.05
    if emit: b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = emit_str
    if image:
        t = nt.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(os.path.join(TEXDIR, image))
        nt.links.new(t.outputs['Color'], b.inputs['Base Color'])
    if wheel_mask:  # vertex colour G channel: 0 = tyre, 1 = rim
        at = nt.nodes.new('ShaderNodeAttribute'); at.attribute_type = 'GEOMETRY'; at.attribute_name = 'Color'; sp = nt.nodes.new('ShaderNodeSeparateColor')
        mix = nt.nodes.new('ShaderNodeMix'); mix.data_type = 'RGBA'
        rgba = lambda socks, n: next(x for x in socks if x.name == n and x.type == 'RGBA')
        nt.links.new(at.outputs['Color'], sp.inputs['Color']); nt.links.new(sp.outputs['Green'], mix.inputs['Factor'])
        rgba(mix.inputs, 'A').default_value = (0.012, 0.012, 0.012, 1); rgba(mix.inputs, 'B').default_value = (0.45, 0.45, 0.45, 1)
        nt.links.new(rgba(mix.outputs, 'Result'), b.inputs['Base Color'])
        mr = nt.nodes.new('ShaderNodeMapRange'); nt.links.new(sp.outputs['Green'], mr.inputs['Value'])
        mr.inputs['To Min'].default_value = 0.9; mr.inputs['To Max'].default_value = 0.3
        nt.links.new(mr.outputs['Result'], b.inputs['Roughness'])
        nt.links.new(sp.outputs['Green'], b.inputs['Metallic'])
    return m
cache = {}
def jeep_mat(n):
    key = n if n.startswith('t_light_d') else re.sub(r"\.\d+$", "", n)
    if key in cache: return cache[key]
    if 'PRIMARY' in key: m = mat(key, (0.38, 0.005, 0.01), 0.45, 0.28, coat=1.0)
    elif 'SECONDARY' in key or key.startswith('mix2'): m = mat(key, (0.03, 0.03, 0.03), 0.6, 0.5)
    elif key.startswith('wheel_01_diff_WHEEL'): m = mat(key, (0.55, 0.56, 0.58), 0.9, 0.25)
    elif key.startswith('wheel_01_diff'): m = mat(key, wheel_mask=True)
    elif key == 't_light_d': m = mat(key, (0.9, 0.9, 0.9), 0.1, 0.05, emit=(1, 0.95, 0.85), emit_str=2.0)
    elif key == 't_light_d.001': m = mat(key, (0.1, 0, 0), 0, 0.2, emit=(1, 0.02, 0.02), emit_str=1.0)
    elif key == 't_light_d.002': m = mat(key, (0.3, 0.12, 0), 0, 0.2, emit=(1, 0.4, 0), emit_str=0.5)
    elif key.startswith('t_light_d'): m = mat(key, (0.7, 0.7, 0.7), 1.0, 0.12)
    elif key.startswith('black'): m = mat(key, (0.006, 0.006, 0.006), 0.1, 0.5)
    elif 'darkgrey' in key: m = mat(key, (0.02, 0.02, 0.02), 0, 0.6)
    elif 'univ-glass' in key: m = mat(key, (0.004, 0.006, 0.008), 0, 0.03, alpha=0.35)
    elif key == 't_tyre_d': m = mat(key, rough=0.9, image='t_tyre_d.png')
    elif key == 't_rim_d': m = mat(key, (0.32, 0.33, 0.34), 0.9, 0.3)
    elif key == 't_logo_d': m = mat(key, metal=0.6, rough=0.35, image='t_logo_d.png')
    elif key == 't_grid_a_d': m = mat(key, rough=0.6, image='t_grid_a_d.png')
    elif key == 't_grid_d_d': m = mat(key, rough=0.6, image='t_grid_d_d.png')
    elif key.startswith('t_engine'): m = mat(key, (0.04, 0.04, 0.04), 0.6, 0.5)
    else: m = mat(key, (0.02, 0.02, 0.02), 0, 0.65)
    cache[key] = m; return m
TYRE = mat('tyre_rubber', (0.018, 0.018, 0.018), 0.0, 0.82)
RIM = mat('rim_alloy', (0.28, 0.29, 0.3), 0.9, 0.3)
for o in jeep_objs:
    if o.type == 'MESH':
        for s in o.material_slots:
            if not s.material: continue
            n = s.material.name
            if n.startswith('wheel_01_diff') and 'WHEEL' not in n:
                s.material = TYRE if max(o.dimensions) > 0.6 else RIM   # tyre and rim are separate meshes
            else: s.material = jeep_mat(n)

# ---- world, sun, camera
for eng in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
    try: sc.render.engine = eng; break
    except TypeError: pass
try: sc.eevee.taa_render_samples = int(P['samples'])
except Exception: pass
for attr, val in (('use_raytracing', True), ('use_shadows', True), ('use_gtao', True)):
    try: setattr(sc.eevee, attr, val)
    except Exception: pass
w = bpy.data.worlds.new("Sky"); sc.world = w; w.use_nodes = True
sky = w.node_tree.nodes.new('ShaderNodeTexSky')
for st in ('MULTIPLE_SCATTERING', 'NISHITA', 'SINGLE_SCATTERING', 'HOSEK_WILKIE'):
    try: sky.sky_type = st; break
    except TypeError: pass
sun_el = math.radians(9)
Rv = Vector((F.y, -F.x, 0))                     # car right
sun_dir = (F * 0.55 - Rv * 0.75).normalized()   # sun in front-left of the car (camera side)
try:
    sky.sun_elevation = sun_el; sky.sun_rotation = math.atan2(sun_dir.x, sun_dir.y)
except Exception: pass
bg = w.node_tree.nodes['Background']; w.node_tree.links.new(sky.outputs['Color'], bg.inputs['Color']); bg.inputs['Strength'].default_value = 0.28
sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", 'SUN')); sc.collection.objects.link(sun)
sun.data.energy = 5.5; sun.data.color = (1.0, 0.8, 0.58); sun.data.angle = math.radians(1.0)
sun.data.use_shadow = True
for k, v in (('shadow_cascade_max_distance', 45.0), ('shadow_maximum_resolution', 0.002), ('shadow_cascade_count', 4)):
    try: setattr(sun.data, k, v)
    except Exception: pass
L = Vector((sun_dir.x * math.cos(sun_el), sun_dir.y * math.cos(sun_el), math.sin(sun_el)))
sun.rotation_euler = (-L).to_track_quat('-Z', 'Y').to_euler()

cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam")); sc.collection.objects.link(cam); sc.camera = cam
car = ground + Vector((0, 0, 0.85))
if P['shot'] == 'front':
    cam.location = ground + F * 6.2 - Rv * 3.4 + Vector((0, 0, 0.75)); cam.data.lens = 42
    target = car + F * 0.2
else:
    cam.location = ground - F * 6.5 + Rv * 3.0 + Vector((0, 0, 1.1)); cam.data.lens = 38
    target = car - F * 0.5 + F * 2.0
cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
cam.data.clip_end = 5000; cam.data.clip_start = 0.1
cam.data.dof.use_dof = True; cam.data.dof.focus_distance = (target - cam.location).length; cam.data.dof.aperture_fstop = 2.4

sc.view_settings.view_transform = 'AgX'
try: sc.view_settings.look = 'AgX - Medium High Contrast'
except TypeError: pass
sc.view_settings.exposure = float(P['exposure'])
res = int(P['res']); sc.render.resolution_x = res; sc.render.resolution_y = res * 9 // 16
sc.render.filepath = os.path.join(ROOT, P['out']); sc.render.image_settings.file_format = 'PNG'
bpy.ops.render.render(write_still=True)
print("RENDERED", sc.render.filepath, sc.render.engine)
