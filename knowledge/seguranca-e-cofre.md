---
title: Segurança e Cofre
type: note
tags:
- seguranca
- criptografia
- certificados
permalink: aurumbit-portal/seguranca-e-cofre
---

# Segurança e Cofre

- [cofre] Segredos e PFX cifrados com AES-256-GCM; chave-mestra protegida pelo DPAPI do Windows. O banco não é todo cifrado - só os campos sensíveis.
- [certificados] A1 (.pfx/.p12) importados por arquivo ou do Cert:\CurrentUser\My; instalação/remoção no Windows; backup .pvbackup protegido por frase-senha.
- [tls] mTLS ICP-Brasil no handshake; cadeia validada pelo Windows; sem correspondência host/certificado a autenticação é cancelada e auditada.
- [pades] Assinatura PAdES-B-T com carimbo de tempo RFC 3161 obrigatório (TSA fora do ar = assinatura bloqueada); original nunca sobrescrito; só o hash vai à TSA.
- [auditoria] Trilha append-only com hash chain (detecta adulteração, exceto remoção da última linha); redaction automática de senhas, tokens, cookies, PFX e chaves.
- [lgpd] Consentimento do titular no cadastro de clientes; PRIVACY.md e TERMS.md em docs/.
- [cnpj] Consulta externa BrasilAPI somente opt-in.

- relates_to [[Arquitetura do AurumBit Portal]]
- relates_to [[Módulo NFS-e]]
