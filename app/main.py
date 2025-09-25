# main.py
"""
API RESTful con FastAPI que integra LlamaIndex para responder preguntas
basadas en documentos usando embeddings locales y ChromaDB.

Cambios clave:
- Lifespan + app.state.query_engine (sin globales).
- Esquemas Pydantic para respuestas.
- FIX NaN%: cálculo de porcentajes solo con fuentes realmente usadas.
- Agregación por archivo; se excluyen fuentes con 0%.
- Umbrales y CORS configurables por ENV.
"""

import os
import math
import logging
import re
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Tuple, DefaultDict
from collections import defaultdict

from fastapi import FastAPI, HTTPException, Query, Depends
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from llama_index.core import (
    VectorStoreIndex,
    SimpleDirectoryReader,
    Settings,
    StorageContext,
)
from llama_index.embeddings.huggingface import HuggingFaceEmbedding
from llama_index.vector_stores.chroma import ChromaVectorStore  # type: ignore
import chromadb

# ---------------------------------
# Configuración
# ---------------------------------
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("docqa")

CORS_ORIGINS = os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",")
CHROMA_DB_PATH = os.getenv("CHROMA_DB_PATH", "./chroma_db")
COLLECTION_NAME = os.getenv("CHROMA_COLLECTION", "documents")
EMBED_MODEL_NAME = os.getenv("EMBED_MODEL_NAME", "sentence-transformers/all-MiniLM-L6-v2")
DATA_DIR = os.getenv("DATA_DIR", "data")

# Umbral para considerar un nodo relevante (similaridad)
SCORE_THRESHOLD = float(os.getenv("SCORE_THRESHOLD", "0.2"))
TOP_K = int(os.getenv("TOP_K", "5"))

# ---------------------------------
# Esquemas de respuesta
# ---------------------------------
class SourceItem(BaseModel):
    file: str
    score: float = Field(..., description="Score agregado (suma) por archivo")
    percent: float = Field(..., description="Porcentaje relativo al total de scores usados")

class QueryResponse(BaseModel):
    query: str
    response: str
    sources: List[SourceItem]
    relevant: bool

class StatusResponse(BaseModel):
    status: str
    embeddings: str
    vector_store: str

# ---------------------------------
# Utilidades de texto
# ---------------------------------
TERM_MAP = {
    "fastapi": ["fastapi", "fast api"],
    "llamaindex": ["llamaindex", "llama index"],
    "python": ["python"],
}
WORD_RX = re.compile(r"\b\w+\b")
SPACE_RX = re.compile(r" +")

def clean_text(s: str) -> str:
    # Normaliza saltos y espacios; mantiene comillas legibles
    s = (
        s.replace("\\r\\n", " ")
        .replace("\\n", " ")
        .replace("\\r", " ")
        .replace("\r\n", " ")
        .replace("\r", " ")
        .replace("\n", " ")
        .replace("\\t", " ")
        .replace('\\"', '"')
        .replace("\\'", "'")
        .replace("\\/", "/")
    )
    return SPACE_RX.sub(" ", s).strip()

def detect_terms(query: str) -> List[str]:
    q = query.lower()
    mentioned: List[str] = []
    for term, vars_ in TERM_MAP.items():
        if any(v in q for v in vars_):
            mentioned.append(term)
    if not mentioned:
        mentioned = [w for w in WORD_RX.findall(q) if len(w) > 3]
    return mentioned

# ---------------------------------
# Núcleo: inicialización e indexación
# ---------------------------------
def initialize_system() -> Any:
    """
    Inicializa LlamaIndex + ChromaDB (o carga si ya existe).
    Retorna un query_engine listo para usar.
    """
    logger.info("Inicializando sistema...")
    # Embeddings locales
    embed_model = HuggingFaceEmbedding(model_name=EMBED_MODEL_NAME)
    Settings.embed_model = embed_model
    Settings.llm = None  # retrieve-only

    chroma_client = chromadb.PersistentClient(path=CHROMA_DB_PATH)

    try:
        chroma_collection = chroma_client.get_collection(COLLECTION_NAME)
        logger.info("Cargando índice existente desde Chroma...")
        vector_store = ChromaVectorStore(chroma_collection=chroma_collection)
        storage_context = StorageContext.from_defaults(vector_store=vector_store)
        index = VectorStoreIndex.from_vector_store(
            vector_store, storage_context=storage_context
        )
    except Exception:
        logger.info("No existe colección previa. Creando nuevo índice...")
        if not os.path.exists(DATA_DIR):
            raise FileNotFoundError(f"Directorio '{DATA_DIR}' no existe")

        documents = SimpleDirectoryReader(DATA_DIR).load_data()
        if not documents:
            raise ValueError(f"No hay documentos en '{DATA_DIR}'")

        # Borrado defensivo de colección si hay conflicto
        try:
            chroma_client.delete_collection(COLLECTION_NAME)
        except Exception:
            pass

        chroma_collection = chroma_client.create_collection(COLLECTION_NAME)
        vector_store = ChromaVectorStore(chroma_collection=chroma_collection)
        storage_context = StorageContext.from_defaults(vector_store=vector_store)
        index = VectorStoreIndex.from_documents(
            documents, storage_context=storage_context, embed_model=embed_model
        )

    query_engine = index.as_query_engine(
        similarity_top_k=TOP_K,
        response_mode="compact",
    )
    logger.info("Sistema inicializado correctamente.")
    return query_engine

# ---------------------------------
# Lifespan / App
# ---------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.query_engine = initialize_system()
    yield
    # Aquí podrías cerrar recursos si aplica.

app = FastAPI(
    lifespan=lifespan,
    title="Document Q&A API",
    description="API para consultas sobre documentos usando LlamaIndex",
    version="1.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in CORS_ORIGINS if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

def get_query_engine():
    qe = getattr(app.state, "query_engine", None)
    if qe is None:
        raise HTTPException(status_code=503, detail="Sistema no inicializado")
    return qe

# ---------------------------------
# Postproceso: texto + fuentes + porcentajes
# ---------------------------------
def process_response_and_sources(
    query: str, response: Any
) -> Tuple[str, List[SourceItem]]:
    """
    Filtra texto relevante según términos de la query y calcula fuentes usadas
    con porcentaje por archivo. Excluye fuentes con 0% y evita NaN.
    """
    mentioned_terms = detect_terms(query)

    used_texts: List[str] = []
    score_by_file: DefaultDict[str, float] = defaultdict(float)

    # Recorremos nodos fuente y nos quedamos con los relevantes (por score y términos)
    if hasattr(response, "source_nodes") and response.source_nodes:
        for sn in response.source_nodes:
            # score válido
            s = float(sn.score) if hasattr(sn, "score") and sn.score is not None else 0.0
            if math.isnan(s) or s < SCORE_THRESHOLD:
                continue

            node = getattr(sn, "node", None)
            if node is None:
                continue

            text = getattr(node, "text", "") or ""
            meta = getattr(node, "metadata", {}) or {}
            file_name = str(meta.get("file_name", "documento")).strip().lower()

            # Relevancia por términos detectados (contenido o filename)
            text_l = text.lower()
            is_relevant = False
            for term in mentioned_terms:
                term_vars = TERM_MAP.get(term, [term])
                if term in text_l or term in file_name or any(v in text_l for v in term_vars):
                    is_relevant = True
                    break

            # Si no detectamos términos específicos, usamos palabras > 3 letras (fallback)
            if not mentioned_terms:
                words = set(WORD_RX.findall(query.lower()))
                if words.intersection(set(WORD_RX.findall(text_l))):
                    is_relevant = True

            if not is_relevant:
                continue

            # Limpiar texto y acumular si no está repetido
            ctext = clean_text(text)
            if ctext and ctext not in used_texts:
                used_texts.append(ctext)

            # Acumular score por archivo
            if file_name:
                score_by_file[file_name] += s

    # Texto final concatenado
    final_text = " ".join(used_texts).strip()

    # Calcular porcentajes por archivo
    items: List[SourceItem] = []
    total_score = sum(v for v in score_by_file.values() if not math.isnan(v) and v > 0.0)

    if total_score > 0.0:
        for fname, sc in score_by_file.items():
            if sc <= 0.0 or math.isnan(sc):
                continue
            percent = round((sc / total_score) * 100.0, 2)
            # Excluir cualquier fuente con 0% (no debería pasar si sc>0)
            if percent <= 0.0:
                continue
            items.append(SourceItem(file=fname, score=round(sc, 4), percent=percent))

        # Ordenar por mayor porcentaje
        items.sort(key=lambda x: x.percent, reverse=True)

    return final_text, items

# ---------------------------------
# Rutas
# ---------------------------------
@app.get("/", response_model=Dict[str, Any])
async def root():
    return {
        "message": "Document Q&A API",
        "version": "1.1.0",
        "endpoints": {"query": "/query?q=pregunta", "docs": "/docs"},
    }

@app.get("/status", response_model=StatusResponse)
async def status():
    return StatusResponse(
        status="ready" if getattr(app.state, "query_engine", None) else "not ready",
        embeddings=f"HuggingFace Local: {EMBED_MODEL_NAME}",
        vector_store=f"ChromaDB @ {CHROMA_DB_PATH}/{COLLECTION_NAME}",
    )

@app.get("/query", response_model=QueryResponse)
async def query_documents(
    q: str = Query(..., description="Pregunta sobre los documentos"),
    qe: Any = Depends(get_query_engine),
):
    q_clean = q.strip()
    if not q_clean:
        raise HTTPException(status_code=400, detail="Consulta vacía")

    try:
        logger.info(f"Consulta: {q_clean}")
        raw = qe.query(q_clean)

        # Procesar texto y fuentes/porcentajes
        response_text, sources = process_response_and_sources(q_clean, raw)

        # Si no hay texto útil o fuentes con score suficiente, devolvemos no relevante
        if not response_text or not sources:
            return QueryResponse(
                query=q_clean,
                response=f"No se encontró información relevante sobre '{q_clean}'",
                sources=[],
                relevant=False,
            )

        return QueryResponse(
            query=q_clean,
            response=response_text,
            sources=sources,
            relevant=True,
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error en /query")
        raise HTTPException(status_code=500, detail=f"Error: {str(e)}")

# ---------------------------------
# Entrypoint local
# ---------------------------------
if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        reload=os.getenv("RELOAD", "0") == "1",
    )
