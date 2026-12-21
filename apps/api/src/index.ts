import express from "express";
import cors from "cors";
import { config } from "dotenv";
config({path:"../../.env"});
const app=express();
app.use(cors({origin:["http://localhost:5173","http://127.0.0.1:5173"]}));
app.use(express.json({limit:"1mb"}));
app.get("/health",(_req,res)=>res.json({status:"ok",service:"api",mode:"synthetic"}));
app.get("/api/phases",(_req,res)=>res.json(["watershed","energy","grid","water"].map(name=>({name,status:"planned"}))));
const port = Number(process.env.API_PORT ?? 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("API_PORT must be an integer between 1 and 65535");
}
app.listen(port,process.env.API_HOST ?? "127.0.0.1",()=>console.log(`API on ${port}`));
