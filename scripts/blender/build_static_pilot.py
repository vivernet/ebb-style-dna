"""Собирает синтетические статические GLB/PNG-варианты пилота Plan-7."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import bpy
import io_scene_gltf2
from mathutils import Vector


def parse_arguments() -> argparse.Namespace:
    """Разбирает параметры после разделителя аргументов Blender."""
    raw_arguments = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Синтетический рендер пилота Plan-7")
    parser.add_argument("--input", required=True, help="Путь к зафиксированному JSON заданий пилота")
    parser.add_argument("--output", required=True, help="Каталог результатов пилота")
    return parser.parse_args(raw_arguments)


def clear_scene() -> None:
    """Удаляет все объекты и созданные пользователем datablock-и сцены."""
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for collection in (bpy.data.meshes, bpy.data.materials, bpy.data.curves, bpy.data.cameras, bpy.data.lights, bpy.data.images):
        for datablock in list(collection):
            if datablock.users == 0:
                collection.remove(datablock)


def build_texture(path: Path) -> bpy.types.Image:
    """Создаёт детерминированную карту шероховатости с едва заметным тиснением."""
    image = bpy.data.images.new("roughness", width=256, height=256, alpha=True)
    pixels: list[float] = []
    for y in range(256):
        for x in range(256):
            grain = 0.68 + (((x * 19 + y * 31 + (x * y) % 17) % 17) / 300)
            pixels.extend((grain, grain, grain, 1.0))
    image.pixels.foreach_set(pixels)
    image.filepath_raw = str(path)
    image.file_format = "PNG"
    image.save()
    image.pack()
    return image


def make_material(name: str, color: tuple[float, float, float, float], image: bpy.types.Image, roughness: float) -> bpy.types.Material:
    """Создаёт PBR-материал с общей встроенной цветовой текстурой."""
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    nodes = material.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    grayscale = nodes.new("ShaderNodeRGBToBW")
    center_texture = nodes.new("ShaderNodeMath")
    center_texture.operation = "SUBTRACT"
    center_texture.inputs[1].default_value = 0.7
    scale_texture = nodes.new("ShaderNodeMath")
    scale_texture.operation = "MULTIPLY"
    scale_texture.inputs[1].default_value = 0.25
    set_roughness = nodes.new("ShaderNodeMath")
    set_roughness.operation = "ADD"
    set_roughness.inputs[1].default_value = roughness
    material.node_tree.links.new(texture.outputs["Color"], grayscale.inputs["Color"])
    material.node_tree.links.new(grayscale.outputs["Val"], center_texture.inputs[0])
    material.node_tree.links.new(center_texture.outputs["Value"], scale_texture.inputs[0])
    material.node_tree.links.new(scale_texture.outputs["Value"], set_roughness.inputs[0])
    material.node_tree.links.new(set_roughness.outputs["Value"], shader.inputs["Roughness"])
    shader.inputs["Base Color"].default_value = color
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = 0.06 if "rim" in name else 0.0
    return material


def appearance_from_instruction(instruction: str) -> dict[str, Any]:
    """Преобразует поддерживаемые стилевые формулировки в параметры материалов."""
    try:
        value = json.loads(instruction)
    except json.JSONDecodeError:
        text = instruction
    else:
        rules = value.get("rules", []) if isinstance(value, dict) else []
        text = " ".join(str(rule.get("text", "")) for rule in rules if isinstance(rule, dict))
    lowered = text.casefold()
    matte = "матов" in lowered or "matte" in lowered
    warm_edge = ("тёп" in lowered or "тепл" in lowered or "warm" in lowered) and ("кром" in lowered or "edge" in lowered)
    cool_shadow = ("холод" in lowered or "прохлад" in lowered or "cool" in lowered) and ("тен" in lowered or "shadow" in lowered)
    return {
        "enamelColor": (0.75, 0.42, 0.22, 1.0) if warm_edge else (0.48, 0.48, 0.48, 1.0),
        "coatColor": (0.10, 0.25, 0.43, 1.0) if cool_shadow else (0.48, 0.48, 0.48, 1.0),
        "rimColor": (0.95, 0.70, 0.34, 1.0) if warm_edge else (0.62, 0.62, 0.62, 1.0),
        "shadowColor": (0.22, 0.31, 0.44, 1.0) if cool_shadow else (0.38, 0.38, 0.38, 1.0),
        "roughness": 0.62 if matte else 0.20,
    }


def add_uv_sphere(name: str, location: tuple[float, float, float], scale: tuple[float, float, float], material: bpy.types.Material, segments: int = 32) -> bpy.types.Object:
    """Добавляет гладкую UV-сферу заданного размера и материала."""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=20, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    obj.data.materials.append(material)
    bpy.ops.object.shade_smooth()
    return obj


def add_cube(name: str, location: tuple[float, float, float], dimensions: tuple[float, float, float], material: bpy.types.Material, bevel: float = 0.0) -> bpy.types.Object:
    """Добавляет кубический компонент с необязательным контролируемым скруглением."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        modifier = obj.modifiers.new("Кромка", "BEVEL")
        modifier.width = bevel
        modifier.segments = 3
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    obj.data.materials.append(material)
    return obj


def add_cylinder(name: str, location: tuple[float, float, float], radius: float, depth: float, material: bpy.types.Material, vertices: int = 48) -> bpy.types.Object:
    """Добавляет вертикальный цилиндр, ориентированный вдоль локальной оси Z."""
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(material)
    for polygon in obj.data.polygons:
        polygon.use_smooth = polygon.normal.z != 0
    return obj


def create_bell(materials: dict[str, bpy.types.Material], variant: int) -> list[bpy.types.Object]:
    """Собирает маячный колокол в габаритах 0,07 м по каждой оси."""
    objects: list[bpy.types.Object] = []
    ring_vertices = 48
    levels = [(0.011, 0.027), (0.014, 0.035), (0.020, 0.031), (0.032, 0.023), (0.048, 0.017), (0.058, 0.015)]
    vertices: list[tuple[float, float, float]] = []
    faces: list[tuple[int, ...]] = []
    for z, radius in levels:
        for index in range(ring_vertices):
            angle = 2 * math.pi * index / ring_vertices
            vertices.append((radius * math.cos(angle), radius * math.sin(angle), z))
    for level in range(len(levels) - 1):
        for index in range(ring_vertices):
            current = level * ring_vertices + index
            next_index = level * ring_vertices + (index + 1) % ring_vertices
            above_next = (level + 1) * ring_vertices + (index + 1) % ring_vertices
            above = (level + 1) * ring_vertices + index
            faces.append((current, next_index, above_next, above))
    faces.append(tuple((len(levels) - 1) * ring_vertices + index for index in range(ring_vertices)))
    mesh = bpy.data.meshes.new("BellShellMesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    shell = bpy.data.objects.new("BellShell", mesh)
    bpy.context.collection.objects.link(shell)
    shell.data.materials.append(materials["enamel"])
    for polygon in shell.data.polygons:
        polygon.use_smooth = True
    objects.append(shell)
    objects.append(add_cylinder("BellTop", (0.0, 0.0, 0.065), 0.009, 0.010, materials["rim"]))
    bpy.ops.mesh.primitive_torus_add(major_radius=0.032, minor_radius=0.003, major_segments=48, minor_segments=12, location=(0.0, 0.0, 0.013))
    bell_rim = bpy.context.object
    bell_rim.name = "BellRim"
    bell_rim.data.materials.append(materials["rim"])
    objects.append(bell_rim)
    objects.append(add_uv_sphere("BellClapper", (0.0, -0.031, 0.004), (0.004, 0.004, 0.004), materials["clapper"], 20))
    if variant == 2:
        objects.append(add_uv_sphere("BellBadge", (0.0, -0.024, 0.035), (0.008, 0.003, 0.009), materials["rim"], 20))
    return objects


def create_keeper(materials: dict[str, bpy.types.Material], variant: int) -> list[bpy.types.Object]:
    """Собирает статичного смотрителя с освещённым лицом и одним фонарём."""
    objects: list[bpy.types.Object] = []
    objects.append(add_cube("BootLeft", (-0.028, 0.0, 0.028), (0.047, 0.084, 0.056), materials["boots"], 0.004))
    objects.append(add_cube("BootRight", (0.028, 0.0, 0.028), (0.047, 0.084, 0.056), materials["boots"], 0.004))
    objects.append(add_cube("LegLeft", (-0.027, 0.0, 0.083), (0.035, 0.048, 0.070), materials["coat"], 0.004))
    objects.append(add_cube("LegRight", (0.027, 0.0, 0.083), (0.035, 0.048, 0.070), materials["coat"], 0.004))
    objects.append(add_uv_sphere("Coat", (0.0, 0.0, 0.190), (0.064, 0.044, 0.095), materials["coat"], 32))
    objects.append(add_uv_sphere("Scarf", (0.0, -0.042, 0.270), (0.032, 0.008, 0.014), materials["rim"], 24))
    objects.append(add_uv_sphere("Head", (0.0, -0.001, 0.337), (0.046, 0.043, 0.054), materials["face"], 32))
    objects.append(add_uv_sphere("EyeLeft", (-0.014, -0.040, 0.345), (0.003, 0.002, 0.003), materials["boots"], 16))
    objects.append(add_uv_sphere("EyeRight", (0.014, -0.040, 0.345), (0.003, 0.002, 0.003), materials["boots"], 16))
    objects.append(add_uv_sphere("Nose", (0.0, -0.045, 0.331), (0.004, 0.003, 0.004), materials["rim"], 16))
    objects.append(add_cylinder("HatBrim", (0.0, 0.0, 0.390), 0.042, 0.008, materials["rim"]))
    objects.append(add_cylinder("HatCrown", (0.0, 0.0, 0.415), 0.032, 0.050, materials["coat"], 32))
    objects.append(add_cube("ArmLeft", (-0.065, 0.0, 0.220), (0.030, 0.047, 0.130), materials["coat"], 0.012))
    objects.append(add_cube("ArmRight", (0.065, 0.0, 0.220), (0.030, 0.047, 0.130), materials["coat"], 0.012))
    objects.append(add_cube("Backpack", (0.0, 0.045, 0.218), (0.060, 0.010, 0.092), materials["boots"], 0.004))
    objects.append(add_uv_sphere("HandLeft", (-0.066, -0.002, 0.150), (0.014, 0.014, 0.014), materials["face"], 20))
    objects.append(add_uv_sphere("HandRight", (0.066, -0.002, 0.150), (0.014, 0.014, 0.014), materials["face"], 20))
    objects.append(add_uv_sphere("LanternGlass", (0.074, -0.020, 0.148), (0.006, 0.006, 0.014), materials["lantern"], 20))
    objects.append(add_cylinder("LanternTop", (0.074, -0.020, 0.165), 0.006, 0.003, materials["rim"], 24))
    objects.append(add_cylinder("LanternBase", (0.074, -0.020, 0.131), 0.006, 0.003, materials["rim"], 24))
    if variant == 2:
        objects.append(add_uv_sphere("CoatButton", (0.0, -0.043, 0.197), (0.006, 0.003, 0.006), materials["rim"], 16))
    return objects


def join_model(objects: list[bpy.types.Object], name: str) -> bpy.types.Object:
    """Применяет геометрию в общих координатах и объединяет статический объект."""
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        obj.select_set(False)
    active = objects[0]
    active.select_set(True)
    bpy.context.view_layer.objects.active = active
    for obj in objects[1:]:
        obj.select_set(True)
    bpy.ops.object.join()
    model = bpy.context.object
    model.name = name
    model.data.name = f"{name}Mesh"
    model.location = (0.0, 0.0, 0.0)
    model.rotation_euler = (0.0, 0.0, 0.0)
    model.scale = (1.0, 1.0, 1.0)
    bpy.context.scene.cursor.location = (0.0, 0.0, 0.0)
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    model.select_set(True)
    bpy.context.view_layer.objects.active = model
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(island_margin=0.02)
    bpy.ops.object.mode_set(mode="OBJECT")
    return model


def aim_at(obj: bpy.types.Object, target: Vector) -> None:
    """Направляет камеру или источник света на заданную точку сцены."""
    obj.rotation_euler = (target - obj.location).to_track_quat("-Z", "Y").to_euler()


def setup_render(profile: dict[str, Any], target_height: float) -> bpy.types.Camera:
    """Создаёт контрольную ортографическую камеру и мягкий свет с прозрачным миром."""
    scene = bpy.context.scene
    camera_data = bpy.data.cameras.new("StaticPilotCamera")
    camera = bpy.data.objects.new("StaticPilotCamera", camera_data)
    scene.collection.objects.link(camera)
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = float(profile["camera"]["orthographicScale"])
    elevation = math.radians(float(profile["camera"]["elevationDegrees"]))
    azimuth = math.radians(float(profile["camera"]["azimuthDegrees"]))
    camera_distance = camera_data.ortho_scale * 1.8
    camera.location = (
        -camera_distance * math.sin(azimuth) * math.cos(elevation),
        -camera_distance * math.cos(azimuth) * math.cos(elevation),
        target_height + camera_distance * math.sin(elevation),
    )
    aim_at(camera, Vector((0.0, 0.0, target_height)))
    scene.camera = camera

    render_profile = profile["render"]
    light_profile = render_profile["lights"]
    key_settings = light_profile["key"]
    key_data = bpy.data.lights.new("WarmKey", type="AREA")
    key = bpy.data.objects.new("WarmKey", key_data)
    scene.collection.objects.link(key)
    key.location = tuple(key_settings["position"])
    key_data.energy = float(key_settings["energy"])
    key_data.color = tuple(key_settings["color"])
    key_data.shape = "DISK"
    key_data.size = float(key_settings["size"])
    aim_at(key, Vector((0.0, 0.0, target_height)))

    fill_settings = light_profile["fill"]
    fill_data = bpy.data.lights.new("CoolFill", type="AREA")
    fill = bpy.data.objects.new("CoolFill", fill_data)
    scene.collection.objects.link(fill)
    fill.location = tuple(fill_settings["position"])
    fill_data.energy = float(fill_settings["energy"])
    fill_data.color = tuple(fill_settings["color"])
    fill_data.size = float(fill_settings["size"])
    aim_at(fill, Vector((0.0, 0.0, target_height)))

    scene.render.engine = render_profile["engine"]
    scene.eevee.taa_render_samples = int(render_profile["samples"])
    scene.eevee.use_raytracing = bool(render_profile["rayTracing"])
    scene.render.film_transparent = render_profile["background"] == "transparent"
    scene.render.image_settings.file_format = render_profile["format"]
    scene.render.image_settings.color_mode = render_profile["colorMode"]
    scene.render.resolution_percentage = int(render_profile["resolutionPercentage"])
    scene.view_settings.view_transform = render_profile["viewTransform"]
    world = bpy.data.worlds.new("StaticPilotWorld") if not bpy.data.worlds else bpy.data.worlds[0]
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = tuple(render_profile["worldColor"])
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = float(render_profile["worldStrength"])
    scene.view_settings.exposure = float(render_profile["exposure"])
    return camera


def build_variant(variant: dict[str, Any], output_root: Path) -> dict[str, str]:
    """Строит Blender-сцену, автономный GLB и PNG-кадр одного варианта."""
    clear_scene()
    asset_directory = output_root / "assets" / variant["variantId"]
    asset_directory.mkdir(parents=True, exist_ok=True)
    texture_path = asset_directory / "roughness.png"
    replicate = int(variant["replicate"])
    appearance = appearance_from_instruction(str(variant["styleInstruction"]))
    texture = build_texture(texture_path)
    materials = {
        "enamel": make_material("Enamel", appearance["enamelColor"], texture, appearance["roughness"]),
        "rim": make_material("WarmRim", appearance["rimColor"], texture, 0.31),
        "clapper": make_material("CoolShadow", appearance["shadowColor"], texture, 0.52),
        "coat": make_material("Coat", appearance["coatColor"], texture, appearance["roughness"]),
        "boots": make_material("Boots", (0.10, 0.08, 0.07, 1.0), texture, 0.57),
        "face": make_material("Face", (0.84, 0.51, 0.30, 1.0), texture, 0.48),
        "lantern": make_material("LanternGlass", (1.0, 0.75, 0.30, 1.0), texture, 0.22),
    }
    objects = create_bell(materials, replicate) if variant["briefId"] == "bell" else create_keeper(materials, replicate)
    model = join_model(objects, variant["variantId"])
    profile = variant["profile"]
    render_profile = profile["render"]
    model["frontAxis"] = profile["frontAxis"]
    target_height = float(profile["dimensions"]["y"]) * 0.5
    setup_render(profile, target_height)
    scene = bpy.context.scene
    scene.render.resolution_x = int(render_profile["width"])
    scene.render.resolution_y = int(render_profile["height"])
    frame_path = asset_directory / "frame.png"
    scene.render.filepath = str(frame_path)
    bpy.ops.render.render(write_still=True)

    blend_path = asset_directory / "source.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path), compress=True)
    glb_path = asset_directory / "model.glb"
    bpy.ops.object.select_all(action="DESELECT")
    model.select_set(True)
    bpy.context.view_layer.objects.active = model
    bpy.ops.export_scene.gltf(
        filepath=str(glb_path),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_extras=True,
    )
    used_materials = {
        model.data.materials[polygon.material_index].name
        for polygon in model.data.polygons
        if polygon.material_index < len(model.data.materials)
    }
    source_metrics = {
        "objectCount": 1,
        "meshCount": 1,
        "triangleCount": sum(max(0, len(polygon.vertices) - 2) for polygon in model.data.polygons),
        "materialCount": len(used_materials),
        "imageCount": 1,
    }
    return {
        "source": str(blend_path.relative_to(output_root)),
        "glb": str(glb_path.relative_to(output_root)),
        "frame": str(frame_path.relative_to(output_root)),
        "textureFile": str(texture_path.relative_to(output_root)),
        "sceneMetrics": source_metrics,
    }


def main() -> None:
    """Создаёт все слоты пилота по сохранённому заданию и фиксирует ответ Blender."""
    arguments = parse_arguments()
    input_path = Path(arguments.input).resolve()
    output_root = Path(arguments.output).resolve()
    output_root.mkdir(parents=True, exist_ok=True)
    input_package = json.loads(input_path.read_text(encoding="utf-8"))
    outputs = [build_variant(variant, output_root) for variant in input_package["variants"]]
    report = {
        "blenderVersion": bpy.app.version_string,
        "blenderBuildHash": bpy.app.build_hash.decode("ascii", errors="replace") if isinstance(bpy.app.build_hash, bytes) else str(bpy.app.build_hash),
        "gltfExporterVersion": ".".join(str(part) for part in io_scene_gltf2.bl_info["version"]),
        "variantCount": len(outputs),
        "outputs": outputs,
    }
    (output_root / "blender-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
