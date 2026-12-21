"""Single deterministic integrated engine (spec 04). Python owns simulation; the API owns persistence."""
from .engine import run_simulation, SimulationValidationError

__all__ = ['run_simulation', 'SimulationValidationError']
