// The examples on docs/check.html. `marked` is what's ticked at first: rule number -> part of the address.
export const EXAMPLES = [
  { name: 'NemoClaw\'s GitHub preset', marked: { 1: '', 2: '' }, policy: `# NemoClaw's own GitHub preset: github.com and its API, any request.
# Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. Apache-2.0.
# From NVIDIA/NemoClaw, nemoclaw-blueprint/policies/presets/github.yaml
name: github
description: GitHub.com and GitHub API access (git, curl, gh)
grant:
  endpoints:
  - host: github.com
    port: 443
    access: full
  - host: api.github.com
    port: 443
    access: full
  binaries:
  - path: "/usr/bin/git"
  - path: "/usr/bin/curl"
  - path: "/usr/bin/gh"
` },
  { name: 'A family assistant', marked: { 2: '' }, policy: `# An assistant that reads the family's mail, moves appointments and messages two people.
version: 1
network_policies:
  family_home:
    endpoints:
      - host: host.openshell.internal
        port: 8710
        protocol: rest
        enforcement: enforce
        rules:
          - allow: { method: GET, path: /inbox/family }
          - allow: { method: GET, path: /inbox/others }
          - allow: { method: GET, path: /calendar }
          - allow: { method: PATCH, path: "/calendar/events/*" }
          - allow: { method: POST, path: /messages/robin }
          - allow: { method: POST, path: /messages/sam }
    binaries:
      - path: /usr/bin/curl
` },
  { name: 'A support desk (made up)', marked: { 1: '' }, policy: `# A made-up support agent: it reads customers' tickets, looks up orders and issues refunds.
version: 1
network_policies:
  desk:
    endpoints:
      - host: desk.example.com
        port: 443
        protocol: rest
        enforcement: enforce
        rules:
          - allow: { method: GET, path: "/tickets/**" }
          - allow: { method: POST, path: "/tickets/*/replies" }
      - host: shop.example.com
        port: 443
        protocol: rest
        enforcement: enforce
        rules:
          - allow: { method: GET, path: "/orders/**" }
          - allow: { method: POST, path: "/orders/*/refunds" }
    binaries:
      - path: /usr/bin/curl
` },
];
