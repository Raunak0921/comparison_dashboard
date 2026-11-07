import sys
from comparison import prediction_service as _impl

sys.modules[__name__] = _impl
