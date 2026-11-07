import sys
from comparison import backend as _impl

sys.modules[__name__] = _impl
