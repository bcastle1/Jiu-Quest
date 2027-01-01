"""Private, offline JiuQuest media worker. Never imported by the public app."""
import os


def prepare_job_storage(folder):
    """Compress private job outputs on Windows when the render tools are installed."""
    if os.name == "nt":
        try:
            from unreal.ArmbarWeb.Tools.render_storage import prepare_output
            prepare_output(folder, dedicated=True)
        except (ImportError, OSError, ValueError):
            pass  # Standalone media workers can run without the Unreal tools.
