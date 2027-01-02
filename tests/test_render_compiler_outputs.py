"""Read-only checks of compiler evidence using disposable Unreal-style projects."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "unreal/ArmbarWeb/Tools"))
import compiler_outputs as compiler

EDITOR = ("ArmbarWebEditor", "Win64", "Development")
WEB = ("ArmbarWeb", "Wasm", "Shipping")
BIGOBJ = bytes.fromhex("0000ffff0200648600000000c7a1bad1eebaa94baf20faf66aa4dcb8")


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode())
    return path


class CompilerOutputTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="JQ build ")
        self.addCleanup(tmp.cleanup)
        self.project = Path(tmp.name).resolve() / "ArmbarWeb"
        self.build = self.project / "Intermediate/Build"
        self.native = self.build / "Win64/x64/UnrealEditor/Development/ArmbarWeb"
        self.source = write(self.project / "Source/ArmbarWeb/ArmbarStage.cpp", "// test")
        self.obj = self.native / "ArmbarStage.cpp.obj"

    def test_receipt_must_describe_this_target_and_its_products(self):
        for args, kind, arch, name in (
            (EDITOR, "Editor", "x64", "ArmbarWebEditor.target"),
            (WEB, "Game", "wasm64", "ArmbarWeb-Wasm-Shipping.target"),
        ):
            target, platform, config = args
            directory = self.project / "Binaries" / platform
            receipt = directory / name
            self.assertEqual(compiler.receipt(self.project, *args), receipt)
            self.assertFalse(compiler.successful_target(self.project, *args))
            data = dict(TargetName=target, Platform=platform, Configuration=config,
                        TargetType=kind, Architecture=arch, Project="../../ArmbarWeb.uproject",
                        BuildProducts=[])
            for output, category in compiler._PRODUCTS[args].items():
                product = write(directory / output, "built")
                data["BuildProducts"].append(dict(Path=f"$(ProjectDir)/Binaries/{platform}/{output}",
                                                  Type=category))
            write(receipt, json.dumps(data))
            self.assertTrue(compiler.successful_target(self.project, *args))
            self.assertEqual(list(compiler.candidates(self.project, *args)), [])
            for invalid in ("{", "[]", json.dumps(dict(data, TargetName="Other")),
                            json.dumps(dict(data, BuildProducts=[])), json.dumps(dict(data, Platform="Other"))):
                write(receipt, invalid)
                self.assertFalse(compiler.successful_target(self.project, *args))
            write(receipt, json.dumps(data))
            write(product, b"")
            self.assertFalse(compiler.successful_target(self.project, *args))
        self.assertIsNone(compiler.receipt(self.project, "../Other", "Win64", "Development"))

    def test_existing_draft_in_baseline_but_never_a_compiler_output(self):
        write(self.obj, b"draft" * 1024)
        other = write(self.native / "Draft.cpp.obj", BIGOBJ + bytes(2000))
        self.assertEqual(list(compiler.candidates(self.project, *EDITOR)), [self.obj])
        self.assertFalse(compiler.is_compiler_output(self.project, other, *EDITOR))
        rsp = self.obj.with_suffix(".obj.rsp")
        command = f'"{self.source.as_posix()}"\n/Fo"{self.obj.as_posix()}"'
        write(rsp, command)
        self.assertFalse(compiler.is_compiler_output(self.project, self.obj, *EDITOR))
        write(self.obj, BIGOBJ + bytes(2000))
        self.assertTrue(compiler.is_compiler_output(self.project, self.obj, *EDITOR))
        for wrong in (command.replace("ArmbarStage.cpp.obj", "Other.obj"),
                      command.replace("ArmbarStage.cpp", "Other.cpp", 1),
                      command + '\n/Fo"Other.obj"'):
            write(rsp, wrong)
            self.assertFalse(compiler.is_compiler_output(self.project, self.obj, *EDITOR))

    def test_shared_pch_requires_exact_creator_and_destination(self):
        base = self.build / "Win64/x64/ArmbarWebEditor/Development/UnrealEd"
        prefix = "SharedPCH.UnrealEd.Project.ValApi.ValExpApi.Cpp20"
        source = write(base / (prefix + ".cpp"), "// generated")
        path = write(base / (prefix + ".h.pch"), b"VCPCH0\0\0" + bytes(2000))
        rsp = base / (prefix + ".h.obj.rsp")
        command = f'"{source.as_posix()}"\n/Yc"{prefix}.h"\n/Fp"{path.as_posix()}"\n/fp:precise'
        write(rsp, command)
        self.assertTrue(compiler.is_compiler_output(self.project, path, *EDITOR))
        write(rsp, command.replace("/Yc", "/Yu"))
        self.assertFalse(compiler.is_compiler_output(self.project, path, *EDITOR))

    def test_wasm_requires_matching_clang_mode_and_destination(self):
        base = self.build / "Wasm/wasm64"
        path = write(base / "UnrealGame/Shipping/ArmbarWeb/ArmbarStage.cpp.o", b"\0asm\1\0\0\0" + bytes(2000))
        pch = write(base / "ArmbarWeb/Shipping/Engine/SharedPCH.Engine.Project.ValApi.ValExpApi.Cpp20.h", "// header")
        header = write(pch.with_suffix(".h.gch"), b"CPCH" + bytes(2000))
        core = write(base / "ArmbarWeb/Shipping/Core/SharedPCH.Core.Cpp20.h", "// generated")
        core_header = write(core.with_suffix(".h.gch"), b"CPCH" + bytes(2000))
        for output, source, mode in ((path, self.source, "c++"), (header, pch, "c++-header"),
                                     (core_header, core, "c++-header")):
            command = f'-x {mode}\n"{source.as_posix()}"\n-o "{output.as_posix()}"'
            rsp = write(output.with_suffix(output.suffix + ".rsp"), command)
            self.assertTrue(compiler.is_compiler_output(self.project, output, *WEB))
            self.assertFalse(compiler.is_compiler_output(self.project, output, *EDITOR))
            write(rsp, command.replace("-x ", "-x wrong"))
            self.assertFalse(compiler.is_compiler_output(self.project, output, *WEB))

    def test_shared_file_and_redirected_ancestor_abort_snapshot(self):
        write(self.obj, BIGOBJ + bytes(2000))
        os.link(self.obj, self.project / "unpublished")
        with self.assertRaises(ValueError):
            list(compiler.candidates(self.project, *EDITOR))
        self.assertFalse(compiler.is_compiler_output(self.project, self.obj, *EDITOR))
        if os.name != "nt":  # Windows junctions are tested separately in the storage tests.
            other = self.project / "other"
            other.mkdir()
            (other / "Intermediate").symlink_to(self.build.parent, target_is_directory=True)
            with self.assertRaises(ValueError):
                list(compiler.candidates(other, *EDITOR))
