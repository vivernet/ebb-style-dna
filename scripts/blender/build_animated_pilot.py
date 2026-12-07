"""Собирает синтетический rigged/animated Plan-8 набор из static Plan-7 сцены."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import bpy
from mathutils import Vector


BONES: dict[str, dict[str, Any]] = {
    "root": {"head": (0.0, 0.0, 0.0), "tail": (0.0, 0.0, 0.080), "parent": None},
    "spine": {"head": (0.0, 0.0, 0.080), "tail": (0.0, 0.0, 0.265), "parent": "root"},
    "neck": {"head": (0.0, 0.0, 0.265), "tail": (0.0, 0.0, 0.310), "parent": "spine"},
    "head": {"head": (0.0, 0.0, 0.295), "tail": (0.0, 0.0, 0.410), "parent": "neck"},
    "upper_arm.L": {"head": (-0.050, 0.0, 0.285), "tail": (-0.065, 0.0, 0.220), "parent": "spine"},
    "upper_arm.R": {"head": (0.050, 0.0, 0.285), "tail": (0.065, 0.0, 0.220), "parent": "spine"},
    "forearm.R": {"head": (0.065, 0.0, 0.220), "tail": (0.066, -0.002, 0.160), "parent": "upper_arm.R"},
    "hand.R": {"head": (0.066, -0.002, 0.160), "tail": (0.074, -0.020, 0.148), "parent": "forearm.R"},
}


def parse_arguments() -> argparse.Namespace:
    """Разбирает аргументы, переданные после разделителя Blender."""
    raw = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Синтетический риг и клип Plan-8")
    parser.add_argument("--manifest", required=True, help="Манифест статического варианта Plan-7")
    parser.add_argument("--output", required=True, help="Пустой каталог производной поставки")
    return parser.parse_args(raw)


def polygon_materials(mesh: bpy.types.Mesh) -> dict[int, set[int]]:
    """Возвращает набор material slot индексов, встреченных у каждой вершины."""
    assigned: dict[int, set[int]] = {vertex.index: set() for vertex in mesh.vertices}
    for polygon in mesh.polygons:
        for vertex_index in polygon.vertices:
            assigned[vertex_index].add(polygon.material_index)
    return assigned


def blend_weights(z: float, lower_bone: str, upper_bone: str, boundary: float) -> dict[str, float]:
    """Смешивает соседние кости линейно в полосе шириной 2 см."""
    low = boundary - 0.01
    high = boundary + 0.01
    if z <= low:
        return {lower_bone: 1.0}
    if z >= high:
        return {upper_bone: 1.0}
    upper_weight = (z - low) / (high - low)
    return {lower_bone: 1.0 - upper_weight, upper_bone: upper_weight}


def vertex_weights(vertex: bpy.types.MeshVertex, material_ids: set[int], slots: dict[str, int]) -> dict[str, float]:
    """Классифицирует вершину по точным координатам и приоритету материала."""
    x, _y, z = (float(component) for component in vertex.co)
    if not all(math.isfinite(component) for component in (x, z)):
        raise ValueError(f"Вершина {vertex.index} содержит нечисловые координаты")
    if slots["LanternGlass"] in material_ids and x >= 0.060 and 0.120 <= z <= 0.180:
        return {"hand.R": 1.0}
    if slots["WarmRim"] in material_ids and x >= 0.060 and 0.120 <= z <= 0.180:
        return {"hand.R": 1.0}
    if z >= 0.295 and abs(x) <= 0.052:
        return {"head": 1.0}
    if z >= 0.265 and abs(x) <= 0.042:
        return {"neck": 1.0}
    if 0.090 <= z < 0.265 and abs(x) <= 0.045:
        return {"spine": 1.0}
    if x <= -0.045 and 0.140 <= z <= 0.300:
        return {"upper_arm.L": 1.0}
    if x >= 0.045 and 0.210 <= z <= 0.300:
        return blend_weights(z, "forearm.R", "upper_arm.R", 0.220)
    if x >= 0.045 and 0.150 <= z < 0.220:
        return blend_weights(z, "hand.R", "forearm.R", 0.160)
    return {"root": 1.0}


def make_armature(mesh_object: bpy.types.Object, output_directory: Path) -> tuple[bpy.types.Object, dict[str, Any]]:
    """Создаёт заданный риг, skin modifier и веса на едином исходном mesh."""
    expected_materials = {"Boots", "Coat", "WarmRim", "Face", "LanternGlass"}
    actual_materials = {material.name for material in mesh_object.data.materials if material}
    if actual_materials != expected_materials:
        raise ValueError(f"Набор material slots не совпадает: ожидается {sorted(expected_materials)}, получено {sorted(actual_materials)}")
    slots = {material.name: index for index, material in enumerate(mesh_object.data.materials) if material}
    armature_data = bpy.data.armatures.new("KeeperRig")
    armature = bpy.data.objects.new("KeeperRig", armature_data)
    bpy.context.scene.collection.objects.link(armature)
    bpy.context.view_layer.objects.active = armature
    armature.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    edit_bones: dict[str, bpy.types.EditBone] = {}
    for name, definition in BONES.items():
        bone = armature_data.edit_bones.new(name)
        bone.head = Vector(definition["head"])
        bone.tail = Vector(definition["tail"])
        bone.roll = 0.0
        edit_bones[name] = bone
    for name, definition in BONES.items():
        parent_name = definition["parent"]
        if parent_name:
            edit_bones[name].parent = edit_bones[parent_name]
            edit_bones[name].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    armature["frontAxis"] = "+Z"
    armature["planId"] = "plan-8"
    for name in BONES:
        mesh_object.vertex_groups.new(name=name)
    material_vertices = polygon_materials(mesh_object.data)
    group_by_name = {group.name: group for group in mesh_object.vertex_groups}
    influence_count = 0
    for vertex in mesh_object.data.vertices:
        weights = vertex_weights(vertex, material_vertices[vertex.index], slots)
        total = sum(weights.values())
        if not math.isclose(total, 1.0, abs_tol=1e-8):
            raise ValueError(f"Сумма весов вершины {vertex.index} равна {total}, а не 1")
        influence_count = max(influence_count, len(weights))
        for bone_name, weight in weights.items():
            group_by_name[bone_name].add([vertex.index], weight, "REPLACE")
    modifier = mesh_object.modifiers.new("KeeperSkin", "ARMATURE")
    modifier.object = armature
    modifier.use_vertex_groups = True
    mesh_object.parent = armature
    mesh_object["frontAxis"] = "+Z"
    mesh_object["sourceVariant"] = "keeper-passport-v1"
    topology = {
        name: {
            "head": list(definition["head"]),
            "tail": list(definition["tail"]),
            "parent": definition["parent"],
            "connected": False,
            "rollDegrees": 0,
        }
        for name, definition in BONES.items()
    }
    report = {
        "boneCount": len(BONES),
        "vertexCount": len(mesh_object.data.vertices),
        "maximumInfluencesPerVertex": influence_count,
        "materialNames": [material.name for material in mesh_object.data.materials if material],
        "topology": topology,
    }
    (output_directory / "topology.json").write_text(json.dumps(topology, indent=2) + "\n", encoding="utf-8")
    return armature, report


def read_bone_topology(armature: bpy.types.Object) -> dict[str, dict[str, Any]]:
    """Повторно читает endpoints, иерархию, connection и roll из Blender scene."""
    bpy.ops.object.select_all(action="DESELECT")
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode="EDIT")
    topology: dict[str, dict[str, Any]] = {}
    for bone in armature.data.edit_bones:
        topology[bone.name] = {
            "head": [float(component) for component in bone.head],
            "tail": [float(component) for component in bone.tail],
            "parent": bone.parent.name if bone.parent else None,
            "connected": bool(bone.use_connect),
            "rollDegrees": math.degrees(float(bone.roll)),
        }
    bpy.ops.object.mode_set(mode="OBJECT")
    return topology


def compare_topology(actual: dict[str, dict[str, Any]], expected: dict[str, dict[str, Any]]) -> None:
    """Отклоняет сохранённый Blender риг при расхождении таблицы костей."""
    if set(actual) != set(expected):
        raise ValueError(f"Состав костей сохранённой сцены отличается: {sorted(actual)}")
    for name, definition in expected.items():
        found = actual[name]
        if found["parent"] != definition["parent"] or found["connected"] is not definition["connected"]:
            raise ValueError(f"Parent/connection кости {name} не совпадает с профилем")
        if abs(float(found["rollDegrees"]) - float(definition["rollDegrees"])) > 1e-4:
            raise ValueError(f"Roll кости {name} не совпадает с профилем")
        for key in ("head", "tail"):
            if any(abs(float(left) - float(right)) > 1e-5 for left, right in zip(found[key], definition[key], strict=True)):
                raise ValueError(f"{key} кости {name} не совпадает с профилем")


def select_character(mesh_object: bpy.types.Object, armature: bpy.types.Object) -> None:
    """Выбирает только персонажа и скелет для glTF экспорта."""
    bpy.ops.object.select_all(action="DESELECT")
    mesh_object.select_set(True)
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature


def export_glb(path: Path, mesh_object: bpy.types.Object, armature: bpy.types.Object, animations: bool) -> None:
    """Экспортирует самодостаточную GLB версию с материалами и skin."""
    select_character(mesh_object, armature)
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_yup=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_extras=True,
        export_animations=animations,
        export_frame_range=True,
        export_frame_step=1,
        export_force_sampling=True,
        export_skins=True,
        export_influence_nb=4,
        export_all_influences=False,
        export_leaf_bone=False,
        export_nla_strips=False,
        export_animation_mode="ACTIONS",
    )


def set_pose(bones: dict[str, bpy.types.PoseBone], pose: dict[str, tuple[float, float, float]]) -> None:
    """Устанавливает локальные Euler XYZ в градусах для контрольной позы."""
    for bone in bones.values():
        bone.rotation_mode = "XYZ"
        bone.rotation_euler = (0.0, 0.0, 0.0)
    for name, angles in pose.items():
        bones[name].rotation_euler = tuple(math.radians(angle) for angle in angles)


def render_png(path: Path, scene: bpy.types.Scene) -> None:
    """Рендерит один кадр PNG RGBA через исходную камеру Plan-7."""
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def render_imported_glb_poses(
    glb_path: Path,
    source_mesh: bpy.types.Object,
    source_armature: bpy.types.Object,
    poses: dict[str, dict[str, tuple[float, float, float]]],
    output_directory: Path,
) -> dict[str, dict[str, list[float]]]:
    """Повторно импортирует rigged GLB и рендерит контрольные позы из него."""
    scene = bpy.context.scene
    original_objects = set(scene.objects)
    source_mesh.hide_render = True
    source_armature.hide_render = True
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    imported_objects = [obj for obj in scene.objects if obj not in original_objects]
    imported_armatures = [obj for obj in imported_objects if obj.type == "ARMATURE"]
    if len(imported_armatures) != 1:
        raise ValueError("Повторный импорт rigged.glb должен содержать одну armature")
    imported_armature = imported_armatures[0]
    imported_meshes = [
        obj for obj in imported_objects
        if obj.type == "MESH" and (
            obj.parent == imported_armature
            or any(modifier.type == "ARMATURE" and modifier.object == imported_armature for modifier in obj.modifiers)
        )
    ]
    if not imported_meshes:
        raise ValueError("Повторный импорт rigged.glb должен дать skin mesh")
    for imported in imported_objects:
        imported.hide_render = imported not in imported_meshes and imported != imported_armature
    (output_directory / "poses").mkdir(exist_ok=True)
    reports: dict[str, dict[str, list[float]]] = {}
    try:
        for pose_id, transforms in poses.items():
            imported_armature.animation_data_clear()
            scene.frame_set(0)
            set_pose(imported_armature.pose.bones, transforms)
            scene.view_layers.update()
            render_png(output_directory / "poses" / f"{pose_id}.png", scene)
            coords: list[Vector] = []
            for imported_mesh in imported_meshes:
                evaluated = imported_mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
                evaluated_mesh = evaluated.to_mesh()
                coords.extend(evaluated.matrix_world @ vertex.co for vertex in evaluated_mesh.vertices)
                evaluated.to_mesh_clear()
            reports[pose_id] = {
                "min": [min(point[axis] for point in coords) for axis in range(3)],
                "max": [max(point[axis] for point in coords) for axis in range(3)],
            }
    finally:
        for imported in imported_objects:
            bpy.data.objects.remove(imported, do_unlink=True)
        source_mesh.hide_render = False
        source_armature.hide_render = False
        scene.view_layers.update()
    return reports


def create_animation(armature: bpy.types.Object) -> bpy.types.Action:
    """Создаёт циклический клип с линейным качанием forearm.R."""
    action = bpy.data.actions.new("lantern-swing")
    armature.animation_data_create()
    armature.animation_data.action = action
    forearm = armature.pose.bones["forearm.R"]
    forearm.rotation_mode = "XYZ"
    # Blender's glTF exporter starts resampling at frame 1, so retain a neutral
    # guard key there while preserving the five specified control keys.
    keys = [(0, 0), (1, 0), (12, 15), (24, 0), (36, -15), (48, 0)]
    for frame, angle in keys:
        forearm.rotation_euler = (0.0, math.radians(angle), 0.0)
        forearm.keyframe_insert(data_path="rotation_euler", index=1, frame=frame, group="forearm.R")
    for fcurve in action.fcurves:
        for point in fcurve.keyframe_points:
            point.interpolation = "LINEAR"
    action.name = "lantern-swing"
    return action


def evaluated_positions(mesh_object: bpy.types.Object) -> list[Vector]:
    """Возвращает мировые позиции вершин после текущей оценки armature modifier."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = mesh_object.evaluated_get(depsgraph)
    evaluated_mesh = evaluated.to_mesh()
    positions = [evaluated.matrix_world @ vertex.co for vertex in evaluated_mesh.vertices]
    evaluated.to_mesh_clear()
    return positions


def material_vertex_indices(mesh: bpy.types.Mesh, material_slot: int) -> set[int]:
    """Находит вершины, использованные полигонами одного material slot."""
    return {
        vertex_index
        for polygon in mesh.polygons
        if polygon.material_index == material_slot
        for vertex_index in polygon.vertices
    }


def measure_animation_motion(
    armature: bpy.types.Object,
    mesh_object: bpy.types.Object,
    scene: bpy.types.Scene,
    lantern_material_slot: int,
) -> dict[str, Any]:
    """Измеряет контрольные перемещения фонаря и предплечья на пиках клипа."""
    scene.frame_set(0)
    neutral = evaluated_positions(mesh_object)
    lantern_vertices = material_vertex_indices(mesh_object.data, lantern_material_slot)
    forearm_group = mesh_object.vertex_groups.get("forearm.R")
    if forearm_group is None:
        raise ValueError("Для измерения движения не найдена группа forearm.R")
    forearm_vertices = {
        vertex.index
        for vertex in mesh_object.data.vertices
        if any(group.group == forearm_group.index and group.weight > 0 for group in vertex.groups)
    }
    if not lantern_vertices or not forearm_vertices:
        raise ValueError("Классификатор не назначил вершины фонаря либо предплечья")
    neutral_lantern = tuple(
        sum(neutral[index][axis] for index in lantern_vertices) / len(lantern_vertices)
        for axis in range(3)
    )
    measured: dict[str, Any] = {}
    for frame, expected_angle in ((12, 15), (36, -15)):
        scene.frame_set(frame)
        positions = evaluated_positions(mesh_object)
        lantern_center = tuple(
            sum(positions[index][axis] for index in lantern_vertices) / len(lantern_vertices)
            for axis in range(3)
        )
        lantern_displacement = (Vector(lantern_center) - Vector(neutral_lantern)).length
        forearm_displacement = max(
            (positions[index] - neutral[index]).length
            for index in forearm_vertices
        )
        measured[f"{expected_angle:+d}deg"] = {
            "frame": frame,
            "forearmMaxDisplacementMeters": forearm_displacement,
            "lanternCentroidDisplacementMeters": lantern_displacement,
        }
        if forearm_displacement < 0.0095 or lantern_displacement < 0.0045:
            raise ValueError(
                f"Клип не достигает порога движения на {expected_angle:+d}°: "
                f"forearm={forearm_displacement:.6f}м, lantern={lantern_displacement:.6f}м"
            )
    for frame in (0, 24, 48):
        scene.frame_set(frame)
        positions = evaluated_positions(mesh_object)
        maximum_return_error = max((current - original).length for current, original in zip(positions, neutral, strict=True))
        if maximum_return_error > 0.01:
            raise ValueError(f"Клип не возвращает геометрию в нейтраль на frame {frame}: {maximum_return_error:.6f}м")
    return measured


def main() -> None:
    """Строит риг, анимацию, контрольные рендеры и 48 кадров."""
    arguments = parse_arguments()
    manifest_path = Path(arguments.manifest).resolve()
    output_directory = Path(arguments.output).resolve()
    output_directory.mkdir(parents=True, exist_ok=True)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("variantId") != "keeper-passport-v1" or manifest.get("planId") != "plan-7":
        raise ValueError("Plan-8 ожидает variantId keeper-passport-v1 из Plan-7")
    mesh_objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if len(mesh_objects) != 1:
        raise ValueError(f"Ожидался один объединённый персонаж-mesh, найдено {len(mesh_objects)}")
    mesh_object = mesh_objects[0]
    if mesh_object.name != "keeper-passport-v1":
        raise ValueError(f"Исходный mesh имеет неожиданное имя {mesh_object.name}")
    scene = bpy.context.scene
    scene.render.resolution_x = 512
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = True
    scene.render.fps = 24
    scene.eevee.taa_render_samples = 4
    scene.eevee.use_raytracing = False
    scene.frame_start = 0
    scene.frame_end = 48
    armature, rig_report = make_armature(mesh_object, output_directory)
    bones = armature.pose.bones
    scene.frame_set(0)
    (output_directory / "poses").mkdir(exist_ok=True)
    poses = {
        "neutral": {},
        "arm-left-up": {"upper_arm.L": (0.0, 60.0, 0.0)},
        "arm-right-forward": {"upper_arm.R": (-35.0, 0.0, 0.0)},
        "head-turn": {"head": (0.0, 0.0, 30.0)},
    }
    scene.view_layers.update()
    pose_reports: dict[str, Any] = {}
    for pose_id, transforms in poses.items():
        armature.animation_data_clear()
        scene.frame_set(0)
        set_pose(bones, transforms)
        scene.view_layers.update()
        evaluated = mesh_object.evaluated_get(bpy.context.evaluated_depsgraph_get())
        evaluated_mesh = evaluated.to_mesh()
        coords = [evaluated.matrix_world @ vertex.co for vertex in evaluated_mesh.vertices]
        pose_reports[pose_id] = {
            "bounds": {
                "min": [min(point[axis] for point in coords) for axis in range(3)],
                "max": [max(point[axis] for point in coords) for axis in range(3)],
            },
            "transformDegrees": {name: list(angles) for name, angles in transforms.items()},
        }
        evaluated.to_mesh_clear()
    armature.animation_data_clear()
    scene.frame_set(0)
    set_pose(bones, {})
    rigged_scene_path = output_directory / "rigged.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(rigged_scene_path), compress=True)
    bpy.ops.wm.open_mainfile(filepath=str(rigged_scene_path))
    scene = bpy.context.scene
    mesh_object = next(obj for obj in scene.objects if obj.type == "MESH")
    armature = next(obj for obj in scene.objects if obj.type == "ARMATURE")
    compare_topology(read_bone_topology(armature), rig_report["topology"])
    bones = armature.pose.bones
    rigged_glb_path = output_directory / "rigged.glb"
    export_glb(rigged_glb_path, mesh_object, armature, animations=False)
    imported_pose_bounds = render_imported_glb_poses(rigged_glb_path, mesh_object, armature, poses, output_directory)
    for pose_id, bounds in imported_pose_bounds.items():
        pose_reports[pose_id]["importedBounds"] = bounds
    action = create_animation(armature)
    lantern_slot = next(index for index, material in enumerate(mesh_object.data.materials) if material.name == "LanternGlass")
    motion_checks = measure_animation_motion(armature, mesh_object, scene, lantern_slot)
    bpy.ops.wm.save_as_mainfile(filepath=str(output_directory / "animated.blend"), compress=True)
    export_glb(output_directory / "animated.glb", mesh_object, armature, animations=True)
    (output_directory / "frames").mkdir(exist_ok=True)
    scene.frame_start = 0
    scene.frame_end = 48
    for frame in range(0, 48):
        scene.frame_set(frame)
        render_png(output_directory / "frames" / f"frame-{frame:03d}.png", scene)
    scene.frame_set(48)
    scene.render.filepath = str(output_directory / "seam.png")
    bpy.ops.render.render(write_still=True)
    report = {
        "schemaVersion": "1.0",
        "planId": "plan-8",
        "variantId": manifest["variantId"],
        "blenderVersion": bpy.app.version_string,
        "exporterVersion": "glTF-Blender-IO",
        "fps": scene.render.fps,
        "frameCount": 48,
        "durationSeconds": 2.0,
        "renderEngine": scene.render.engine,
        "renderSamples": scene.eevee.taa_render_samples,
        "rayTracing": scene.eevee.use_raytracing,
        "clipName": action.name,
        "interpolation": "LINEAR",
        "keys": [{"frame": frame, "timeSeconds": frame / 24, "rotationYDegrees": angle} for frame, angle in [(0, 0), (12, 15), (24, 0), (36, -15), (48, 0)]],
        "rig": rig_report,
        "poses": pose_reports,
        "motionChecks": motion_checks,
    }
    (output_directory / "blender-report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
