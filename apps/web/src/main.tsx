import React from "react";
import {createRoot} from "react-dom/client";
import "./style.css";
function App(){return <main className="p-8 max-w-5xl mx-auto"><h1 className="text-3xl font-bold">HydroGrid AI</h1><p className="my-4">HG-001 · Synthetic demonstration · Scaffold</p><section className="grid grid-cols-2 gap-4">{["Watershed","Hybrid Energy","Grid Digital Twin","Water Distribution"].map(p=><article key={p} className="border rounded-xl p-6"><h2 className="font-semibold">{p}</h2><p>Implementation pending</p></article>)}</section></main>}
createRoot(document.getElementById("root")!).render(<App/>);
