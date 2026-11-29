require "test_helper"

class ViteBuildLockTest < ActiveSupport::TestCase
  test "processes that find no build at the same time share one" do
    Dir.mktmpdir do |root|
      FileUtils.mkdir_p(File.join(root, "config"))
      FileUtils.cp(Rails.root.join("config/vite.json"), File.join(root, "config"))
      build_log = File.join(root, "builds")

      workers = 3.times.map do
        fork { exit!(slow_vite(root, build_log).builder.build ? 0 : 1) }
      end

      assert workers.map { |pid| Process.wait2(pid).last }.all?(&:success?)
      assert_equal "build\n", File.read(build_log)
    end
  end

  private
    def slow_vite(root, build_log)
      ViteRuby.new(root:, mode: "test").tap do |vite|
        vite.logger = Logger.new(nil)
        vite.define_singleton_method(:run) do |*|
          File.write(build_log, "build\n", mode: "a")
          sleep 0.5
          manifest = config.known_manifest_paths.first
          FileUtils.mkdir_p(manifest.dirname)
          manifest.write("{}")
          [ "", "", Struct.new(:success?).new(true) ]
        end
      end
    end
end
