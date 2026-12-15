# The caller stages the verified bundle alongside the running .app on the same volume.
pid=$1
installed=$2
stage=$3
data_dir=$4

open_app() {
  /usr/bin/open --env "CUBICLE_DATA_DIR=$data_dir" "$installed"
}

# Bound the wait so a quit prevented by the OS leaves the existing app usable.
attempts=0
while kill -0 "$pid" 2>/dev/null; do
  if [ "$attempts" -ge 120 ]; then
    /bin/rm -rf "$stage"
    exit 1
  fi
  attempts=$((attempts + 1))
  /bin/sleep 1
done

if ! "$stage/swap-bundles" "$installed" "$stage/Cubicle.app"; then
  open_app
  /bin/rm -rf "$stage"
  exit 1
fi
# Keep the previous bundle if LaunchServices reports a startup failure.
if open_app; then
  /bin/rm -rf "$stage"
else
  /usr/bin/open -R "$installed"
fi
