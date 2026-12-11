import bpy, math, os, sys, json
from mathutils import Matrix, Vector
argv = sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else []
P = dict(scale=0.41, hx=-0.38, hz_gl=0.12, hy_gl=0.86, hip=-78, knee=72, lean=-12, render=1)
for a in argv:
    k,v=a.split("="); P[k]=float(v)
ROOT=os.path.abspath(".")
texdir=os.path.join(ROOT,"race-car-driver-low-poly/textures")
for img in bpy.data.images:
    if img.filepath:
        p=os.path.join(texdir, os.path.splitext(os.path.basename(img.filepath))[0]+".png")
        if os.path.exists(p): img.filepath=p; img.reload()
for o in list(bpy.data.objects):
    if o.type!='MESH': bpy.data.objects.remove(o)
D={o.name.replace("DRIVER:",""): o for o in bpy.data.objects}
# bake object transforms into mesh data
for o in D.values():
    o.data.transform(o.matrix_world); o.matrix_world=Matrix.Identity(4)
def rot_about(p, deg, axis='X'):
    return Matrix.Translation(p) @ Matrix.Rotation(math.radians(deg),4,axis) @ Matrix.Translation(-p)
def xf(names, M):
    for n in names: D[n].data.transform(M)
J={'hipL':Vector((0.22,-0.21,-0.12)),'hipR':Vector((-0.22,-0.21,-0.12)),'kneeL':Vector((0.24,-0.2,-1.05)),'kneeR':Vector((-0.24,-0.2,-1.05)),
   'waist':Vector((0,-0.21,0.0)),'shL':Vector((0.47,-0.17,1.27)),'shR':Vector((-0.47,-0.17,1.27)),'elL':Vector((0.76,-0.16,0.58)),'elR':Vector((-0.76,-0.16,0.58)),
   'grL':Vector((0.97,-0.235,0.05)),'grR':Vector((-0.97,-0.235,0.05))}
upper=['polymsh_detached2','polymsh_detached4','COLLARE_HANS1','head','HELMET_GLASS_SUB0','HELMET_GLASS_SUB1','HELMET_SUB0','HELMET_SUB1',
       'polymsh_detached1','polymsh_detached5','polymsh_extracted','polymsh_extracted4','polymsh_extracted3','polymsh_extracted5']
M=rot_about(J['waist'],P['lean']); xf(upper,M)
for k in ['shL','shR','elL','elR','grL','grR']: J[k]=M@J[k]
for side,thigh,shin,foot in [('L','Driver_Body','polymsh_extracted8','polymsh_extracted9'),('R','Driver_Body1','polymsh_extracted6','polymsh_extracted7')]:
    Mh=rot_about(J['hip'+side],P['hip']); xf([thigh,shin,foot],Mh); kn=Mh@J['knee'+side]
    Mk=rot_about(kn,P['knee']); xf([shin,foot],Mk)
hipMid=(J['hipL']+J['hipR'])/2
H=Vector((P['hx'], -P['hz_gl'], P['hy_gl']))  # gl (x,y,z) -> blender (x,-z,y)
G=Matrix.Translation(H) @ Matrix.Rotation(math.pi,4,'Z') @ Matrix.Scale(P['scale'],4) @ Matrix.Translation(-hipMid)
for o in D.values(): o.data.transform(G)
for k in J: J[k]=G@J[k]
gl=lambda v:[round(v.x,4),round(v.z,4),round(-v.y,4)]
# arm objects: origin at joints, named for the runtime IK
names={'polymsh_detached1':('drv_upperarm_L','shL'),'polymsh_detached5':('drv_upperarm_R','shR'),
       'polymsh_extracted':('drv_forearm_L','elL'),'polymsh_extracted4':('drv_forearm_R','elR'),
       'polymsh_extracted3':('drv_glove_L','elL'),'polymsh_extracted5':('drv_glove_R','elR')}
for src,(dst,j) in names.items():
    o=D[src]; p=J[j]; o.data.transform(Matrix.Translation(-p)); o.location=p; o.name=dst
for side in 'LR':
    o=bpy.data.objects['drv_upperarm_'+side]; o['elbow']=gl(J['el'+side]); o['shoulder']=gl(J['sh'+side]); o['grip']=gl(J['gr'+side])
print("JOINTS", json.dumps({k:gl(v) for k,v in J.items()}))
for o in bpy.data.objects:
    if not o.name.startswith('drv_'): o.name='drv_'+o.name.replace('polymsh_','')
bpy.ops.object.select_all(action='SELECT')
out=os.path.join(ROOT,"race-car-driver-low-poly/glb/driver_seated.glb")
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_selection=True, export_extras=True, export_yup=True)
print("EXPORTED", out)
if P['render']:
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT,"jeep-wrangler-adventure-rubicon-wwwvecarzcom/source/jeep wrangler adventure rubicon001.glb"))
    def mark(gl_pos, r=0.03):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=(gl_pos[0], -gl_pos[2], gl_pos[1]))
    mark([-0.379,1.259,-0.445],0.05)
    for k in ['shL','shR','elL','elR','grL','grR','hipL','hipR']: mark(gl(J[k]))
    sc=bpy.context.scene; sc.render.engine='BLENDER_WORKBENCH'; sh=sc.display.shading
    sh.color_type='TEXTURE'; sh.show_xray=True; sh.xray_alpha=0.35
    sc.render.resolution_x=800; sc.render.resolution_y=600
    cam=bpy.data.objects.new("C", bpy.data.cameras.new("C")); sc.collection.objects.link(cam); sc.camera=cam
    cam.data.type='ORTHO'
    ctr=Vector((-0.38, 0.2, 1.2))
    for name,d,os_ in [("side",(-6,0,0),2.2),("front",(0,6,0),2.2),("top",(0,-0.01,6),2.6)]:
        cam.location=ctr+Vector(d); cam.data.ortho_scale=os_
        cam.rotation_euler=(ctr-cam.location).to_track_quat('-Z','Y').to_euler()
        sc.render.filepath="/private/tmp/claude-501/s/914697198908/scratchpad/seat_"+name+".png"; bpy.ops.render.render(write_still=True)
