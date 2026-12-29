#!/bin/bash
# install_systemd_unit.sh - install the user systemd unit for wotter.
#
# Usage:
#   install_systemd_unit.sh [--config <path>] [--unit <name>] [--entry <path>]
#                            [--node <path>] [--no-start] [--print-unit] [--remove] [--help]
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${script_dir}/../../lib/service_unit_owner.sh"
repo_root="$(cd "${script_dir}/../../.." && pwd)"
tool_root="${repo_root}/08_devOps_projects/wotter"

config_path="${HOME}/.config/wotter/config.json"
unit_name="wotter"
entry_path="${tool_root}/dist/src/cli.js"
node_path="$(command -v node || true)"
start_it="yes"
print_it="no"
remove_it="no"

usage() {
	printf 'Usage:\n'
	printf '  install_systemd_unit.sh [--config <path>] [--unit <name>] [--entry <path>]\n'
	printf '                           [--node <path>] [--no-start] [--print-unit] [--remove] [--help]\n'
}

refuse_unknown_argument() {
	printf 'REFUSED: install_systemd_unit.sh does not know the argument "%s".\n' "$1" >&2
	printf 'The known arguments are: --config <path>, --unit <name>, --entry <path>, --node <path>, --no-start, --print-unit, --remove, --help\n' >&2
	printf 'The way out:\n' >&2
	printf '  install_systemd_unit.sh --help\n' >&2
	exit 2
}

refuse_missing_value() {
	printf 'REFUSED: the argument "%s" needs a value, but the command line ended.\n' "$1" >&2
	printf 'The way out:\n' >&2
	printf '  install_systemd_unit.sh %s <value>\n' "$1" >&2
	exit 2
}

while [[ $# -gt 0 ]]; do
	case "$1" in
	--config) [[ $# -ge 2 ]] || refuse_missing_value "$1"; config_path="$2"; shift 2 ;;
	--unit) [[ $# -ge 2 ]] || refuse_missing_value "$1"; unit_name="$2"; shift 2 ;;
	--entry) [[ $# -ge 2 ]] || refuse_missing_value "$1"; entry_path="$2"; shift 2 ;;
	--node) [[ $# -ge 2 ]] || refuse_missing_value "$1"; node_path="$2"; shift 2 ;;
	--no-start) start_it="no"; shift ;;
	--print-unit) print_it="yes"; shift ;;
	--remove) remove_it="yes"; shift ;;
	--help) usage; exit 0 ;;
	*) refuse_unknown_argument "$1" ;;
	esac
done

if [[ -z "${node_path}" ]]; then
	printf 'REFUSED: node was not found on PATH.\n' >&2
	printf 'The way out:\n' >&2
	printf '  install_systemd_unit.sh --node /path/to/node\n' >&2
	exit 1
fi

if [[ ! -f "${entry_path}" ]]; then
	printf 'REFUSED: the build of wotter is missing: %s\n' "${entry_path}" >&2
	printf 'The way out:\n' >&2
	printf '  cd %s && npm run build\n' "${tool_root}" >&2
	exit 1
fi

base_service_path="${HOME}/.local/bin:${HOME}/.opencode/bin:${HOME}/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"
node_dir="$(dirname "${node_path}")"
case ":${base_service_path}:" in
*":${node_dir}:"*) service_path="${base_service_path}" ;;
*) service_path="${node_dir}:${base_service_path}" ;;
esac

if [[ "${remove_it}" == "yes" ]]; then
	remove_service_unit "${node_path}" wotter "${unit_name}"
	exit 0
fi

unit_text="$(
	printf '[Unit]\n'
	printf 'Description=wotter - workstation version monitor and updater\n'
	printf 'After=default.target\n'
	printf '\n'
	printf '[Service]\n'
	printf 'Type=simple\n'
	printf 'Environment="PATH=%s"\n' "${service_path}"
	if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
		printf 'Environment="WSL_DISTRO_NAME=%s"\n' "${WSL_DISTRO_NAME}"
	fi
	printf 'EnvironmentFile=-%s/.config/opencode/.env\n' "${HOME}"
	printf 'ExecStart=%s %s serve --config %s\n' "${node_path}" "${entry_path}" "${config_path}"
	printf 'Restart=on-failure\n'
	printf 'RestartSec=10\n'
	printf '\n'
	printf '[Install]\n'
	printf 'WantedBy=default.target\n'
)"

if [[ "${print_it}" == "yes" ]]; then
	printf '%s\n' "${unit_text}"
	exit 0
fi

unit_dir="${HOME}/.config/systemd/user"
unit_file="${unit_dir}/${unit_name}.service"
mkdir -p "${unit_dir}"
printf '%s\n' "${unit_text}" >"${unit_file}"

register_ui_entry="${tool_root}/dist/src/register-ui.js"
if [[ -f "${register_ui_entry}" ]]; then
	"${node_path}" --input-type=module -e \
		'import { pathToFileURL } from "node:url"; const mod = await import(pathToFileURL(process.argv[1]).href); mod.registerWotterUiFromConfig(process.argv[2]);' \
		"${register_ui_entry}" "${config_path}"
fi

systemctl --user daemon-reload
record_unit_as_owner "${node_path}" wotter "${unit_name}"

if [[ "${start_it}" == "yes" ]]; then
	systemctl --user enable --now "${unit_name}.service"
	systemctl --user is-active --quiet "${unit_name}.service"
fi
