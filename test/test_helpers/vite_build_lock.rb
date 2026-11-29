# Vite Ruby's own build lock is a Mutex, which forked test workers don't share:
# on a cold run each one would build into the same folder. Behind a file lock the
# first builds, and the rest then find its recorded result.
module ViteBuildLock
  def build(*)
    config.build_cache_dir.mkpath
    File.open(config.build_cache_dir.join("test-build.lock"), File::RDWR | File::CREAT) do |lock|
      lock.flock(File::LOCK_EX)
      super
    end
  end
end

ViteRuby::Builder.prepend(ViteBuildLock)
