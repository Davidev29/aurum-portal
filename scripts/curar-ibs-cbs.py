import json
from pathlib import Path

base = Path(r"C:\Users\david\OneDrive\Documentos\MULTI-GOV")
class_path = base / "docs/utils" / "classTrib.json"
ind_path = base / "docs/utils" / "indOper.json"
out_dir = base / "shared" / "catalogos"
out_dir.mkdir(parents=True, exist_ok=True)

class_data = json.loads(class_path.read_text(encoding="utf-8"))
ind_data = json.loads(ind_path.read_text(encoding="utf-8"))

def clean(v):
    return v.strip() if isinstance(v, str) else v

# ---- CST (todos os 18) ----
cst_list = []
for grp in class_data:
    codes = [c["cClassTrib"] for c in grp.get("classificacoesTributarias", [])]
    nfse_codes = [
        c["cClassTrib"]
        for c in grp.get("classificacoesTributarias", [])
        if c.get("IndNFSE") is True
    ]
    cst_list.append(
        {
            "codigo": clean(grp["CST"]),
            "descricao": clean(grp["DescricaoCST"]),
            "temNfse": len(nfse_codes) > 0,
            "totalClasses": len(codes),
            "classesNfse": sorted(nfse_codes),
            "indRedAliq": bool(grp.get("IndRedAliq")),
            "indRedBC": bool(grp.get("IndRedBC")),
            "indTransfCred": bool(grp.get("IndTransfCred")),
            "indDif": bool(grp.get("IndDif")),
        }
    )
cst_list.sort(key=lambda x: x["codigo"])

# ---- cClassTrib serviços (IndNFSE=true, 73) ----
cclass = []
for grp in class_data:
    cst = clean(grp["CST"])
    desc_cst = clean(grp["DescricaoCST"])
    for c in grp.get("classificacoesTributarias", []):
        if c.get("IndNFSE") is not True:
            continue
        if c.get("FimVigencia"):
            continue
        cclass.append(
            {
                "codigo": clean(c["cClassTrib"]),
                "descricao": clean(c["DescricaoClassTrib"]),
                "cst": cst,
                "descricaoCst": desc_cst,
                "pRedIBS": c.get("pRedIBS", 0),
                "pRedCBS": c.get("pRedCBS", 0),
                "tipoAliquota": clean(c.get("TipoAliquota")),
                "link": clean(c.get("Link")),
                "indCredPresOper": bool(c.get("IndCredPresOper")),
                "indEstornoCred": bool(c.get("IndEstornoCred")),
                "indTribRegular": bool(c.get("IndTribRegular")),
            }
        )
cclass.sort(key=lambda x: x["codigo"])
assert len({x["codigo"] for x in cclass}) == len(cclass), "duplicata cClassTrib"

# ---- cIndOp (39, flag servico) ----
SERVICO_OPS = {
    "020201", "020301",
    "030101", "030102", "030103", "030104",
    "040101",
    "050101", "050102", "050103", "050104", "050201",
    "060101",
    "070101", "070102",
    "080101",
    "090101", "090102",
    "100101", "100102", "100301", "100302", "100401",
}
cindop = []
for d in ind_data:
    code = clean(d["codOperacao"])
    cindop.append(
        {
            "codigo": code,
            "nome": clean(d["nomeOperacao"]),
            "dispositivoLegal": clean(d["texDispLegal"]),
            "localOperacao": clean(d["texLocalOperacao"]),
            "localFornec": clean(d["texLocalFornec"]),
            "caracteristica": clean(d["texCaractFornec"]),
            "servico": code in SERVICO_OPS,
            "inicioVigencia": clean(d.get("dthIniVig")),
            "fimVigencia": d.get("dthFimVig"),
        }
    )
cindop.sort(key=lambda x: x["codigo"])

(out_dir / "nfse-cst.json").write_text(
    json.dumps(cst_list, ensure_ascii=False, indent=2), encoding="utf-8"
)
(out_dir / "nfse-cclasstrib.json").write_text(
    json.dumps(cclass, ensure_ascii=False, indent=2), encoding="utf-8"
)
(out_dir / "nfse-cindop.json").write_text(
    json.dumps(cindop, ensure_ascii=False, indent=2), encoding="utf-8"
)
print(f"CST={len(cst_list)} CCLASS={len(cclass)} CINDOP={len(cindop)} servicos={sum(1 for x in cindop if x['servico'])}")
