# HydroFlow CFD worker: pinned OpenFOAM v2506 (OpenCFD/ESI, GPL-3.0, used as an unmodified separate program)
# plus a Python venv for geometry, meshing, post-processing, surrogate and optimisation. Optional service
# (compose profile "hydroflow"); the main stack never depends on it.
FROM opencfd/openfoam-run:2506@sha256:690476d30ce93c50b7c8e75ff49fd59faa55b78fae72b90aaba54337f7e0afc5
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /opt/hydroflow/requirements.txt
RUN python3 -m venv /opt/hydroflow/venv && /opt/hydroflow/venv/bin/pip install --no-cache-dir -r /opt/hydroflow/requirements.txt
RUN useradd --create-home --uid 10001 hydroflow && mkdir -p /data && chown hydroflow /data
COPY hydroflow /opt/hydroflow/app/hydroflow
ENV PATH=/opt/hydroflow/venv/bin:$PATH PYTHONPATH=/opt/hydroflow/app OMP_NUM_THREADS=1 HYDROFLOW_DATA=/data
USER hydroflow
WORKDIR /data
EXPOSE 8100
# OpenFOAM environment is sourced by the base image entrypoint for login shells; the worker sources it per command.
ENTRYPOINT []
CMD ["python3", "-m", "uvicorn", "hydroflow.server:app", "--host", "0.0.0.0", "--port", "8100"]
