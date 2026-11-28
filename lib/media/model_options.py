"""Build Responses API model parameters from the saved workbench settings."""


def reasoning_options(effort):
    return {"reasoning": {"effort": effort}} if effort else {}


def text_model_options(settings):
    return {"model": settings["textModel"], **reasoning_options(settings.get("textReasoningEffort"))}
