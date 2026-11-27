#!/bin/bash
# rpm after-remove (electron-builder.yml, rpm.afterRemove). The default script only removes the
# /usr/bin link; the rpm does not own its folders, so /opt/Duckvert stayed behind as empty
# directories (found by K-08). $1 is 0 when the package is erased and 1 on an upgrade.
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove 'duckvert' '/usr/bin/duckvert'
else
    rm -f '/usr/bin/duckvert'
fi
if [ "$1" = "0" ]; then
    rm -rf '/opt/Duckvert'
fi
